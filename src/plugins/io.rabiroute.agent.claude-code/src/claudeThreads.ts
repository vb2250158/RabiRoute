import { open } from "node:fs/promises";
import path from "node:path";
import type { AgentAdapterInvocation } from "@rabiroute/plugin-sdk";
import {
  pageNativeAgentThreadMessages, type NativeThreadMessageEntry
} from "@rabiroute/host-api/agentAdapters/managerNativeOperations";
import { EndpointDeliveryNotSentError } from "@rabiroute/host-api/agentRequests/deliveryFailure";
import type { NativeOwnerDelivery } from "@rabiroute/host-api/agentRequests/nativeOwnerDelivery";
import { normalizePathForComparison as workspace } from "@rabiroute/host-api/shared/pathPolicy";
import { claudeMessageText, readClaudeSessions, type ClaudeSessionRecord } from "./claudeCodeSessions.js";
import { isClaudeSessionId } from "./claudeCodeConfig.js";
import { claudeCodeNotifier, type ClaudeCodeNotifier } from "./claudeCode.js";

type List = { query: string; limit: number; offset: number; allowedWorkspaces: string[] };
type Send = { threadId: string; prompt: string; cwd?: string; imagePaths?: string[]; model?: string; reasoningEffort?: string };

function summary(record: ClaudeSessionRecord) {
  const { id, name, updatedAt, projectPath: cwd } = record;
  return { id, title: name, updatedAt, cwd, ...(!cwd || !path.isAbsolute(cwd) ? { readOnly: true } : {}) };
}

async function messages(file: string, sessionId: string, signal?: AbortSignal) {
  const entries: NativeThreadMessageEntry[] = [];
  const handle = await open(file, "r");
  try {
    let sequence = 0;
    for await (const line of handle.readLines({ signal })) {
      sequence++;
      let row;
      try { row = JSON.parse(line); } catch { continue; }
      const role = row?.type;
      if ((role !== "user" && role !== "assistant") || row.isSidechain || row.isMeta
        || (row.sessionId !== undefined && row.sessionId !== sessionId)
        || (row.message?.role && row.message.role !== role)) continue;
      const content = claudeMessageText(row.message);
      if (!content?.trim()) continue;
      entries.push({ sequence, record: { type: "message", role, content,
        ...(typeof row.timestamp === "string" ? { timestamp: row.timestamp } : {}),
        ...(typeof row.uuid === "string" ? { id: row.uuid } : {}) } });
    }
  } finally { await handle.close(); }
  return entries;
}

export function createClaudeThreads(root: string, lifetime: AbortSignal, readOnly: () => boolean,
  notifier: () => Pick<ClaudeCodeNotifier, "resume"> = claudeCodeNotifier) {
  function check(invocation?: AgentAdapterInvocation) {
    lifetime.throwIfAborted();
    invocation?.signal?.throwIfAborted();
    invocation?.assertCurrent?.();
  }

  async function directory(input: List, invocation?: AgentAdapterInvocation) {
    check(invocation);
    const allowed = new Set(input.allowedWorkspaces.map(workspace));
    const page = await readClaudeSessions(root, {
      query: input.query, limit: input.limit, offset: input.offset, signal: invocation?.signal,
      accept: record => isClaudeSessionId(record.id) && (!allowed.size || Boolean(record.projectPath && allowed.has(workspace(record.projectPath))))
    });
    check(invocation);
    return { threads: page.sessions.map(summary), nextOffset: page.nextOffset,
      complete: !page.hasMore && !page.unreadableProjects.length && page.total < 2000 };
  }

  async function read(id: string, invocation?: AgentAdapterInvocation) {
    check(invocation);
    if (!isClaudeSessionId(id)) throw new Error("请提供完整的 Claude Code 会话 ID。");
    const page = await readClaudeSessions(root, { exactId: id, limit: 2, signal: invocation?.signal });
    check(invocation);
    if (page.sessions.length !== 1) throw Object.assign(new Error("无法唯一定位原 Claude Code 会话，请核对会话 ID。"), { statusCode: 404 });
    return page.sessions[0];
  }

  async function send(input: Send, invocation?: AgentAdapterInvocation, deliveryId?: string, authorize?: () => void | Promise<void>) {
    let started = false;
    try {
      check(invocation);
      if (readOnly()) throw new Error("Manager is read-only.");
      if (input.imagePaths?.length || input.model || input.reasoningEffort) throw new Error("Claude Code 会话仅支持发送文本，模型沿用原端设置。");
      const { threadId, cwd, prompt } = input;
      if (!isClaudeSessionId(threadId) || !prompt.trim()) throw new Error("请指定 Claude Code 原会话和消息。");
      const target = cwd || (await read(threadId, invocation)).projectPath;
      if (!target || !path.isAbsolute(target)) throw new Error("Claude Code 未记录原会话工作目录。");
      const nativeReceiptId = await notifier().resume({
        threadId, prompt, workspace: target, deliveryId,
        async beforeSend() {
          const session = await read(threadId, invocation);
          if (!session.projectPath || workspace(session.projectPath) !== workspace(target)) throw new Error("工作目录与 Claude Code 原会话不一致。");
          await authorize?.();
          check(invocation);
          if (readOnly()) throw new Error("Manager is read-only.");
        },
        onStart() { started = true; }
      });
      return { threadId, transport: "process" as const, acceptedBy: "claude_code_cli",
        action: "started" as const, openedThread: false, ...(nativeReceiptId ? { nativeReceiptId } : {}) };
    } catch (error) {
      const failure = error as { code?: string; category?: string } | undefined;
      if ((!started && failure?.code !== "AGENT_DELIVERY_UNCONFIRMED") || failure?.category === "not-installed") {
        throw new EndpointDeliveryNotSentError(error);
      }
      throw Object.assign(new Error("Claude Code 未确认投递，请核对原会话的消息记录。", { cause: error }),
        { code: "AGENT_DELIVERY_UNCONFIRMED", sessionId: input.threadId });
    }
  }

  return {
    "directory.list": directory,
    "threads.list": async (input: List, invocation?: AgentAdapterInvocation) => (await directory(input, invocation)).threads,
    "threads.read": async ({ threadId }: { threadId: string }, invocation?: AgentAdapterInvocation) => summary(await read(threadId, invocation)),
    async "threads.history"(input: { sessionId: string; limit?: number; cursor?: string }, invocation?: AgentAdapterInvocation) {
      const record = await read(input.sessionId, invocation);
      const entries = await messages(record.transcriptPath, record.id, invocation?.signal);
      check(invocation);
      return pageNativeAgentThreadMessages(record.id, "claude-code-transcript", entries, input);
    },
    "threads.send": send,
    async "endpoint.execute"(_payload: unknown, invocation?: AgentAdapterInvocation) {
      const args = invocation?.nativeArgs as [NativeOwnerDelivery, unknown, () => void | Promise<void>] | undefined;
      if (!args || typeof args[2] !== "function") throw new EndpointDeliveryNotSentError("缺少 Claude Code 的原始投递授权。");
      const [delivery, , authorize] = args;
      const { cwd, model, reasoningEffort, localImages } = delivery.executionOptions;
      return send({ threadId: delivery.target.sessionId, prompt: delivery.prompt, cwd, model, reasoningEffort,
        imagePaths: localImages?.map(image => image.path) }, invocation, delivery.deliveryId, authorize);
    }
  };
}
