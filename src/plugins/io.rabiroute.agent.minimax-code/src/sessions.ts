import type { readMiniMaxIndex } from "./sessionIndex.js";
import { filterNativeAgentThreads, pageNativeAgentThreadMessages, type AgentNativeOperation } from "@rabiroute/host-api/agentAdapters/managerNativeOperations";
import { EndpointDeliveryNotSentError } from "@rabiroute/host-api/agentRequests/deliveryFailure";
import type { NativeOwnerDelivery } from "@rabiroute/host-api/agentRequests/nativeOwnerDelivery";
import { normalizePathForComparison as workspaceKey } from "@rabiroute/host-api/shared/pathPolicy";
import { findMcode, listMcodeSessions, McodeTargetBusyError, readMcodeHistory, runMcodeTurn, type Launch } from "./mcode.js";

type Invocation = Parameters<AgentNativeOperation>[1];
type Send = { threadId: string; prompt: string; cwd?: string; imagePaths?: string[] };

export function createMcodeSessionOperations(
  lifetime: AbortSignal, readOnly: () => boolean, findLaunch = findMcode, readIndex?: typeof readMiniMaxIndex
): Record<string, AgentNativeOperation> {
  const signal = (request?: AbortSignal) => request ? AbortSignal.any([lifetime, request]) : lifetime;
  function executable(): Launch {
    const launch = findLaunch();
    if (!launch) throw new Error("未找到 MiniMax Code 命令行工具。请安装官方 mcode 后刷新会话。");
    return launch;
  }
  async function catalog(launch: Launch, invocation?: Invocation) {
    invocation?.assertCurrent?.();
    const result = await listMcodeSessions(launch, signal(invocation?.signal), true);
    invocation?.assertCurrent?.();
    return result.sessions.map(row => ({ id: row.sessionId, title: row.title || row.sessionId, cwd: row.cwd, updatedAt: row.updatedAt }));
  }
  async function read(launch: Launch, id: string, invocation?: Invocation) {
    const session = (await catalog(launch, invocation)).find(row => row.id === id);
    if (!session) throw new Error("当前 MiniMax Code 账号找不到该会话。请检查原会话 ID 和登录。");
    return session;
  }
  async function send(input: Send, invocation?: Invocation, beforeStart?: () => void | Promise<void>, deliveryMode?: "queue" | "steer") {
    if (!input.prompt.trim()) throw new Error("请填写 MiniMax Code 会话消息。");
    if (input.imagePaths?.length) throw new Error("MiniMax Code 会话投递当前支持文本。");
    if (readOnly()) throw new Error("Manager is read-only.");
    const launch = executable();
    const session = await read(launch, input.threadId, invocation);
    if (input.cwd && workspaceKey(input.cwd) !== workspaceKey(session.cwd)) throw new Error("投递工作目录与 MiniMax Code 原会话不一致。");
    const turn = await runMcodeTurn(launch, { workspace: session.cwd, sessionId: session.id, prompt: input.prompt,
      signal: signal(invocation?.signal), beforeStart: async () => {
        invocation?.assertCurrent?.();
        await beforeStart?.();
      } });
    return { threadId: session.id, action: "started" as const, openedThread: false, acceptedBy: "minimax_code_exec_session",
      nativeTurnId: turn.turnId, transport: "process" as const };
  }
  /** A busy session is not a failure: the message never reached the owner, so the delivery stays prepared. */
  function busyFailure(error: McodeTargetBusyError, deliveryMode?: "queue" | "steer"): Error {
    if (deliveryMode === "steer") {
      return Object.assign(new Error("MiniMax Code 的插话能力属于持有该会话的桌面进程，Rabi 以独立进程无法向正在运行的回合插话。改用 deliveryMode=queue，Rabi 会保留原投递编号并在本轮结束后重投。"),
        { code: "AGENT_DELIVERY_STEER_UNSUPPORTED", sessionId: error.sessionId });
    }
    return new EndpointDeliveryNotSentError(error);
  }
  return {
    "threads.list": async (input, invocation) => {
      invocation?.assertCurrent?.();
      signal(invocation?.signal).throwIfAborted();
      const rows = readIndex?.() ?? await catalog(executable(), invocation);
      return filterNativeAgentThreads(rows, input);
    },
    "threads.read": ({ threadId }, invocation) => read(executable(), threadId, invocation),
    async "threads.history"({ sessionId, cursor, limit }, invocation) {
      const launch = executable();
      const session = await read(launch, sessionId, invocation);
      const messages = await readMcodeHistory(launch, { sessionId, cwd: session.cwd }, signal(invocation?.signal));
      invocation?.assertCurrent?.();
      return pageNativeAgentThreadMessages(sessionId, "minimax-code-acp", messages, { cursor, limit });
    },
    "threads.send": async (input, invocation) => {
      try { return await send(input, invocation); }
      catch (error) { if (error instanceof McodeTargetBusyError) throw busyFailure(error); throw error; }
    },
    async "endpoint.execute"(_payload, invocation) {
      const args = invocation?.nativeArgs as [NativeOwnerDelivery, unknown, () => void | Promise<void>] | undefined;
      if (!args) throw new Error("缺少 MiniMax Code 原会话投递上下文。");
      const [delivery, , authorize] = args;
      const { cwd, localImages, model, reasoningEffort, minimaxCodeDeliveryMode } = delivery.executionOptions;
      let started = false;
      try {
        await authorize();
        if (model !== undefined || reasoningEffort !== undefined) throw new Error("MiniMax Code 会话投递沿用原会话模型设置。");
        return await send({ threadId: delivery.target.sessionId, prompt: delivery.prompt, cwd,
          imagePaths: localImages?.map(image => image.path) }, invocation, async () => {
          await authorize();
          started = true;
        }, minimaxCodeDeliveryMode);
      } catch (error) {
        if (error instanceof McodeTargetBusyError) throw busyFailure(error, minimaxCodeDeliveryMode);
        if (!started) throw new EndpointDeliveryNotSentError(error);
        throw error;
      }
    }
  };
}
