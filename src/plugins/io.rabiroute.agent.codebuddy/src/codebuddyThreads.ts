import { open } from "node:fs/promises";
import path from "node:path";
import type { AgentAdapterInvocation } from "@rabiroute/plugin-sdk";
import { pageNativeAgentThreadMessages, type NativeThreadMessageEntry } from "@rabiroute/host-api/agentAdapters/managerNativeOperations";
import { EndpointDeliveryNotSentError } from "@rabiroute/host-api/agentRequests/deliveryFailure";
import type { NativeOwnerDelivery } from "@rabiroute/host-api/agentRequests/nativeOwnerDelivery";
import { CodebuddyDeliveryError, deliverCodebuddyMessage } from "./codebuddyCli.js";
import {
  codebuddyMessageText, findCodebuddySession, isCodebuddySessionId, normalizeWorkspacePath, readCodebuddyDirectory,
  type CodebuddySessionSummary
} from "./codebuddySessions.js";

type List = { query: string; limit: number; offset: number; allowedWorkspaces: string[] };
type Send = { threadId: string; prompt: string; cwd?: string; model?: string; reasoningEffort?: string; imagePaths?: string[] };

function summary(row: CodebuddySessionSummary) {
  const { id, name: title, projectPath: cwd } = row;
  return { id, title, cwd, updatedAt: row.updatedAt ?? row.fileUpdatedAt, ...(!cwd || !path.isAbsolute(cwd) ? { readOnly: true } : {}) };
}

export function createCodebuddyThreads(home: string, lifetime: AbortSignal, readOnly: () => boolean, deliver = deliverCodebuddyMessage) {
  function check(invocation?: AgentAdapterInvocation) {
    lifetime.throwIfAborted();
    invocation?.signal?.throwIfAborted();
    invocation?.assertCurrent?.();
  }

  async function directory(input: List, invocation?: AgentAdapterInvocation) {
    check(invocation);
    const query = input.query.trim().toLowerCase();
    const allowed = new Set(input.allowedWorkspaces.map(normalizeWorkspacePath));
    const signal = invocation?.signal ? AbortSignal.any([lifetime, invocation.signal]) : lifetime;
    const page = await readCodebuddyDirectory(home, input.limit, signal, input.offset, session => {
      if (allowed.size && !allowed.has(normalizeWorkspacePath(session.projectPath))) return false;
      return !query || [session.name, session.id, session.projectPath].some(value => value?.toLowerCase().includes(query));
    });
    check(invocation);
    return { threads: page.sessions.map(summary), complete: page.complete,
      ...(!page.complete ? { nextOffset: input.offset + page.sessions.length } : {}) };
  }

  function read(id: string, invocation?: AgentAdapterInvocation) {
    check(invocation);
    const session = findCodebuddySession(home, id);
    if (!session || session.id !== id) throw Object.assign(new Error("找不到原 CodeBuddy 会话。"), { statusCode: 404 });
    return session;
  }

  async function send(input: Send, invocation?: AgentAdapterInvocation, authorize?: () => void | Promise<void>) {
    let started = false;
    try {
      check(invocation);
      if (readOnly()) throw new Error("Manager is read-only.");
      if (input.model || input.reasoningEffort || input.imagePaths?.length) throw new Error("CodeBuddy 会话仅支持发送文本，模型沿用原端设置。");
      if (!isCodebuddySessionId(input.threadId) || !input.prompt.trim()) throw new Error("请指定原 CodeBuddy 会话和消息。");
      const receipt = await deliver(input.prompt, {
        threadId: input.threadId, workspace: input.cwd,
        exact: {
          async authorize() {
            await authorize?.();
            check(invocation);
            if (readOnly()) throw new Error("Manager is read-only.");
          },
          onStart() { started = true; }
        }
      });
      if (!receipt.observed || !receipt.resumed || receipt.created || receipt.sessionId !== input.threadId) {
        throw new Error("CodeBuddy 未在原会话中确认本次投递。");
      }
      return { threadId: receipt.sessionId, action: "started" as const, openedThread: false, acceptedBy: "codebuddy_cli",
        transport: "process" as const, ...(receipt.nativeReceiptId ? { nativeReceiptId: receipt.nativeReceiptId } : {}) };
    } catch (error) {
      if (!started || (error instanceof CodebuddyDeliveryError && ["not-installed", "workspace-missing"].includes(error.category))) {
        throw new EndpointDeliveryNotSentError(error);
      }
      throw Object.assign(new Error("CodeBuddy 未确认投递，请先核对原会话记录。", { cause: error }),
        { code: "AGENT_DELIVERY_UNCONFIRMED", sessionId: input.threadId });
    }
  }

  return {
    "directory.list": directory,
    "threads.list": async (input: List, invocation?: AgentAdapterInvocation) => (await directory(input, invocation)).threads,
    "threads.read": ({ threadId }: { threadId: string }, invocation?: AgentAdapterInvocation) => summary(read(threadId, invocation)),
    async "threads.history"(input: { sessionId: string; cursor?: string; limit?: number }, invocation?: AgentAdapterInvocation) {
      const session = read(input.sessionId, invocation);
      const handle = await open(session.transcriptPath, "r");
      const entries: NativeThreadMessageEntry[] = [];
      try {
        let sequence = 0;
        for await (const line of handle.readLines({ signal: invocation?.signal })) {
          sequence++;
          let item;
          try { item = JSON.parse(line); } catch { continue; }
          if (item?.type !== "message" || (item.role !== "user" && item.role !== "assistant")
            || (item.sessionId !== undefined && item.sessionId !== session.id)) continue;
          const content = codebuddyMessageText(item);
          if (!content) continue;
          const at = typeof item.timestamp === "number" ? new Date(item.timestamp) : undefined;
          entries.push({ sequence, record: { type: "message", role: item.role, content,
            ...(at && Number.isFinite(at.getTime()) ? { timestamp: at.toISOString() } : {}),
            ...(typeof item.id === "string" ? { id: item.id } : {}) } });
        }
      } finally { await handle.close(); }
      check(invocation);
      return pageNativeAgentThreadMessages(session.id, "codebuddy-transcript", entries, input);
    },
    "threads.send": send,
    async "endpoint.execute"(_payload: unknown, invocation?: AgentAdapterInvocation) {
      const args = invocation?.nativeArgs as [NativeOwnerDelivery, unknown, () => void | Promise<void>] | undefined;
      if (!args || typeof args[2] !== "function") throw new EndpointDeliveryNotSentError("缺少 CodeBuddy 原始投递授权。");
      const [delivery, , authorize] = args;
      const { cwd, model, reasoningEffort, localImages } = delivery.executionOptions;
      return send({ threadId: delivery.target.sessionId, prompt: delivery.prompt, cwd, model, reasoningEffort,
        imagePaths: localImages?.map(image => image.path) }, invocation, authorize);
    }
  };
}
