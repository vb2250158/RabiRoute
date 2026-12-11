import { filterNativeAgentThreads, pageNativeAgentThreadMessages, type AgentNativeOperation } from "@rabiroute/host-api/agentAdapters/managerNativeOperations";
import { EndpointDeliveryNotSentError } from "@rabiroute/host-api/agentRequests/deliveryFailure";
import type { NativeOwnerDelivery } from "@rabiroute/host-api/agentRequests/nativeOwnerDelivery";
import { normalizePathForComparison as workspaceKey } from "@rabiroute/host-api/shared/pathPolicy";
import { listSessions, readSessionMessages, runTurn, withAcp, type AcpOptions } from "./acp.js";

type Send = { threadId: string; prompt: string; cwd?: string; imagePaths?: string[] };
type Invocation = Parameters<AgentNativeOperation>[1];

export function createAntigravityCliSessionOperations(
  lifetime: AbortSignal, readOnly: () => boolean, native: AcpOptions = {}
): Record<string, AgentNativeOperation> {
  const options = (signal?: AbortSignal, read = false) => ({ ...native,
    signal: AbortSignal.any([lifetime, ...(signal ? [signal] : []), ...(read ? [AbortSignal.timeout(45_000)] : [])])
  });
  async function catalog(invocation?: Invocation) {
    invocation?.assertCurrent?.();
    const result = await withAcp(options(invocation?.signal, true), listSessions);
    invocation?.assertCurrent?.();
    return result.map(row => ({ id: row.sessionId, title: row.title || row.sessionId, cwd: row.cwd, updatedAt: row.updatedAt }));
  }
  async function read(id: string, invocation?: Invocation) {
    const session = (await catalog(invocation)).find(row => row.id === id);
    if (!session) throw new Error("当前 Antigravity CLI 账号找不到该会话。请检查原会话 ID 和登录。");
    return session;
  }
  async function send(input: Send, invocation?: Invocation, beforePrompt?: () => void | Promise<void>) {
    if (input.imagePaths?.length) throw new Error("Antigravity CLI 会话投递当前支持文本。");
    if (readOnly()) throw new Error("Manager is read-only.");
    const session = await read(input.threadId, invocation);
    if (input.cwd && workspaceKey(input.cwd) !== workspaceKey(session.cwd)) throw new Error("投递工作目录与 Antigravity CLI 原会话不一致。");
    const turn = await runTurn({ ...options(invocation?.signal), cwd: session.cwd, sessionId: session.id, prompt: input.prompt,
      assertCurrent: invocation?.assertCurrent, beforePrompt, failOnPermissionRequest: true });
    if (turn.stopReason !== "end_turn") throw Object.assign(new Error("Antigravity CLI 本轮未正常完成，请查看原会话。"), { sessionId: session.id });
    return { threadId: session.id, action: "started" as const, openedThread: false, acceptedBy: "antigravity_cli_acp_session", transport: "acp" as const };
  }
  return {
    "threads.list": async (input, invocation) => filterNativeAgentThreads(await catalog(invocation), input),
    "threads.read": ({ threadId }, invocation) => read(threadId, invocation),
    async "threads.history"({ sessionId, cursor, limit }, invocation) {
      const session = await read(sessionId, invocation);
      const messages = await readSessionMessages({ ...options(invocation?.signal, true), cwd: session.cwd, sessionId });
      invocation?.assertCurrent?.();
      return pageNativeAgentThreadMessages(sessionId, "antigravity-cli-acp", messages, { cursor, limit });
    },
    "threads.send": (input, invocation) => send(input, invocation),
    async "endpoint.execute"(_payload, invocation) {
      const args = invocation?.nativeArgs as [NativeOwnerDelivery, unknown, () => void | Promise<void>] | undefined;
      if (!args) throw new Error("缺少 Antigravity CLI 原会话投递上下文。");
      const [delivery, , authorize] = args;
      const { cwd, localImages, model, reasoningEffort } = delivery.executionOptions;
      let started = false;
      try {
        await authorize();
        if (model !== undefined || reasoningEffort !== undefined) throw new Error("Antigravity CLI 会话投递沿用原会话模型设置。");
        return await send({ threadId: delivery.target.sessionId, prompt: delivery.prompt, cwd,
          imagePaths: localImages?.map(image => image.path) }, invocation, async () => {
          await authorize();
          started = true;
        });
      } catch (error) {
        if (!started) throw new EndpointDeliveryNotSentError(error);
        throw error;
      }
    }
  };
}
