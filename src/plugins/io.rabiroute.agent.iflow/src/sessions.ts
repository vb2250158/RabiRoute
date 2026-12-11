import { createReadStream } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { filterNativeAgentThreads, pageNativeAgentThreadMessages, type AgentNativeOperation, type NativeThreadMessageEntry } from "@rabiroute/host-api/agentAdapters/managerNativeOperations";
import { EndpointDeliveryNotSentError } from "@rabiroute/host-api/agentRequests/deliveryFailure";
import type { NativeOwnerDelivery } from "@rabiroute/host-api/agentRequests/nativeOwnerDelivery";
import { normalizeComparablePath } from "@rabiroute/host-api/agentAdapters/managerScanShared";
import { contentToText, readIflowSessions, resolveIflowHome, type IflowSessionCandidate } from "./iflowCliContract.js";
import { sendIflowSessionTurn } from "./iflowCli.js";

type Invocation = Parameters<AgentNativeOperation>[1];
type Send = { threadId: string; prompt: string; cwd?: string; imagePaths?: string[] };

function summary(session: IflowSessionCandidate) {
  return { id: session.id, title: session.name, cwd: session.projectPath, updatedAt: session.updatedAt };
}

export async function readIflowThreadMessages(file: string, signal: AbortSignal, start = 0): Promise<NativeThreadMessageEntry[]> {
  signal.throwIfAborted();
  const input = createReadStream(file, { start, encoding: "utf8", signal });
  const lines = createInterface({ input, crlfDelay: Infinity });
  const entries: NativeThreadMessageEntry[] = [];
  let sequence = 0;
  try {
    for await (const line of lines) {
      sequence++;
      let item;
      try { item = JSON.parse(line); } catch { continue; }
      const nativeRole = item?.message?.role ?? item?.role ?? item?.type;
      const role = nativeRole === "user" ? "user"
        : ["assistant", "model", "gemini"].includes(nativeRole) ? "assistant" : undefined;
      if (!role) continue;
      const content = contentToText(item.message?.parts ?? item.message?.content ?? item.parts ?? item.content);
      if (content.trim()) entries.push({ sequence, record: { type: "message", role, content,
        timestamp: typeof item.timestamp === "string" ? item.timestamp : undefined } });
    }
    return entries;
  } finally {
    lines.close();
    input.destroy();
  }
}

export function createIflowSessionOperations(lifetime: AbortSignal, readOnly: () => boolean, native = {
  home: () => resolveIflowHome().home, sendTurn: sendIflowSessionTurn
}): Record<string, AgentNativeOperation> {
  function signal(invocation?: Invocation) {
    invocation?.assertCurrent?.();
    const current = invocation?.signal ? AbortSignal.any([lifetime, invocation.signal]) : lifetime;
    current.throwIfAborted();
    return current;
  }
  const sessions = (home: string) => readIflowSessions(home, { includeRegistryOnly: false }).sessions;
  function read(home: string, id: string, cwd?: string) {
    const matches = sessions(home).filter(row => row.id === id);
    const match = cwd ? matches.filter(row => normalizeComparablePath(row.projectPath) === normalizeComparablePath(cwd)) : matches;
    if (!match.length) throw new Error(matches.length
      ? "投递工作目录与 iFlow 原会话不一致。" : "iFlow CLI 找不到该会话的原生记录。请核对会话 ID。");
    if (match.length > 1) throw new Error("多个 iFlow 项目拥有该会话 ID，请指定原工作目录。");
    return match[0];
  }
  async function send(input: Send, invocation?: Invocation, beforeStart?: () => void | Promise<void>) {
    if (input.imagePaths?.length) throw new Error("iFlow CLI 会话投递当前支持文本。");
    if (!input.prompt.trim()) throw new Error("请填写 iFlow CLI 会话消息。");
    if (readOnly()) throw new Error("Manager is read-only.");
    const current = signal(invocation);
    const home = native.home();
    const session = read(home, input.threadId, input.cwd);
    const cwd = session.projectPath;
    if (!cwd || !path.isAbsolute(cwd)) throw new Error("iFlow 未记录原工作目录。请在原项目打开会话后刷新。");
    let started = false;
    try {
      const turn = await native.sendTurn({ home, cwd, sessionId: session.id, prompt: input.prompt, signal: current, beforeStart: async () => {
        invocation?.assertCurrent?.();
        await beforeStart?.();
        started = true;
      } });
      const appended = await readIflowThreadMessages(turn.transcriptPath, current, turn.start);
      if (!appended.some(entry => entry.record.role === "user" && entry.record.content.trim() === turn.submittedPrompt.trim())) {
        throw new Error("原会话未记录本次消息。");
      }
      return { threadId: session.id, action: "started" as const, openedThread: false, acceptedBy: "iflow_session_transcript", transport: "process" as const };
    } catch (error) {
      if (!started) throw error;
      throw Object.assign(new Error("iFlow 投递结果待确认，请先检查原会话。", { cause: error }),
        { code: "AGENT_DELIVERY_UNCONFIRMED", sessionId: session.id });
    }
  }
  return {
    "threads.list": (input, invocation) => {
      signal(invocation);
      return filterNativeAgentThreads(sessions(native.home()).map(summary), input);
    },
    "threads.read": ({ threadId }, invocation) => {
      signal(invocation);
      return summary(read(native.home(), threadId));
    },
    async "threads.history"({ sessionId, cursor, limit }, invocation) {
      const current = signal(invocation);
      const session = read(native.home(), sessionId);
      const messages = await readIflowThreadMessages(session.transcriptPath, current);
      invocation?.assertCurrent?.();
      return pageNativeAgentThreadMessages(sessionId, "iflow-cli-jsonl", messages, { cursor, limit });
    },
    "threads.send": (input, invocation) => send(input, invocation),
    async "endpoint.execute"(_payload, invocation) {
      const args = invocation?.nativeArgs as [NativeOwnerDelivery, unknown, () => void | Promise<void>] | undefined;
      if (!args) throw new Error("缺少 iFlow CLI 原会话投递上下文。");
      const [delivery, , authorize] = args;
      const { cwd, localImages, model, reasoningEffort } = delivery.executionOptions;
      let started = false;
      try {
        await authorize();
        if (model !== undefined || reasoningEffort !== undefined) throw new Error("iFlow CLI 会话投递沿用原会话模型设置。");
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
