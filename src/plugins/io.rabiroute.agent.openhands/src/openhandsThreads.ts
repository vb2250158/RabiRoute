import type { AgentThreadSummary } from "@rabiroute/host-api/agentThreads";
import { EndpointDeliveryNotSentError } from "@rabiroute/host-api/agentRequests/deliveryFailure";
import { normalizeComparablePath } from "@rabiroute/host-api/agentAdapters/managerScanShared";
import { OpenHandsServerError, type OpenHandsAgentServerClient } from "./openhandsAgentServer.js";
import { buildOpenHandsMessageBody, type OpenHandsConversation } from "./openhandsContract.js";

function toThread(conversation: OpenHandsConversation): AgentThreadSummary & { status?: string } {
  return {
    id: conversation.id,
    ...(conversation.executionStatus ? { status: conversation.executionStatus } : {}),
    title: conversation.name,
    updatedAt: conversation.updatedAt,
    cwd: conversation.workspacePath
  };
}

function messageEntry(value: unknown) {
  const event = value as { kind?: string; id?: string; timestamp?: string; llm_message?: { role?: string; content?: unknown } } | null;
  const message = event?.llm_message;
  if (event?.kind !== "MessageEvent" || !event.id || !event.timestamp || !message) return [];
  if (message.role !== "user" && message.role !== "assistant") return [];
  const content = (Array.isArray(message.content) ? message.content : [])
    .filter((part): part is { type: "text"; text: string } => part?.type === "text" && typeof part.text === "string")
    .map(part => part.text).join("\n");
  if (!content.trim()) return [];
  // OpenHands uses a native ISO timestamp with microseconds. The timezone-free
  // value is ordered in server local time and must not depend on Manager TZ.
  const timestamp = event.timestamp;
  const millis = Date.parse(/(?:Z|[+-]\d{2}:\d{2})$/i.test(timestamp) ? timestamp : `${timestamp}Z`);
  const fraction = /\.(\d+)/.exec(timestamp)?.[1] ?? "";
  const sequence = millis * 1000 + Number(fraction.padEnd(6, "0").slice(3, 6));
  return Number.isSafeInteger(sequence) ? [{ sequence, record: { type: "message", id: event.id, role: message.role, content, timestamp } }] : [];
}

export function createOpenHandsThreads(clientFor: () => OpenHandsAgentServerClient) {
  async function read(client: OpenHandsAgentServerClient, threadId: string, signal?: AbortSignal) {
    if (!threadId) throw new Error("An OpenHands conversation ID is required.");
    const conversation = await client.getConversation(threadId, { signal });
    if (conversation?.id !== threadId) throw new Error(`OpenHands conversation ${threadId} was not found on the configured Agent Server.`);
    return conversation;
  }

  return {
    async list({ query, limit, offset, allowedWorkspaces }: { query: string; limit: number; offset: number; allowedWorkspaces: string[] }, signal?: AbortSignal) {
      const client = clientFor();
      const needle = query.trim().toLowerCase();
      const workspaces = new Set(allowedWorkspaces.map(normalizeComparablePath));
      const threads: AgentThreadSummary[] = [];
      let matched = 0;
      let pageId: string | undefined;
      do {
        const page = await client.searchConversations({ limit: 100, pageId, signal });
        for (const conversation of page.conversations) {
          if (workspaces.size && (!conversation.workspacePath || !workspaces.has(normalizeComparablePath(conversation.workspacePath)))) continue;
          if (needle && !`${conversation.id}\n${conversation.name}\n${conversation.workspacePath ?? ""}`.toLowerCase().includes(needle)) continue;
          if (matched++ >= offset) threads.push(toThread(conversation));
          if (threads.length >= limit) return threads;
        }
        if (page.nextPageId === pageId) break;
        pageId = page.nextPageId;
      } while (pageId);
      return threads;
    },
    async read(threadId: string, signal?: AbortSignal) {
      const conversation = await read(clientFor(), threadId, signal);
      return { ...toThread(conversation), status: conversation.executionStatus, live: conversation.live };
    },
    async history({ sessionId, cursor, limit }: { sessionId: string; cursor?: string; limit?: number }, signal?: AbortSignal) {
      if (!sessionId) throw new Error("An OpenHands conversation ID is required.");
      const client = clientFor();
      const page = await client.searchMessageEvents(sessionId, { limit: Math.min(100, Math.max(1, limit ?? 50)), pageId: cursor, signal });
      return { source: "openhands-agent-server-events", sessionId, entries: page.events.flatMap(messageEntry).reverse(), direction: "older" as const, nextCursor: page.nextPageId };
    },
    async send({ threadId, prompt, cwd }: { threadId: string; prompt: string; cwd?: string }, signal?: AbortSignal, assertCurrent?: () => void | Promise<void>) {
      const client = clientFor();
      try {
        const conversation = await read(client, threadId, signal);
        if (cwd && conversation.workspacePath && normalizeComparablePath(cwd) !== normalizeComparablePath(conversation.workspacePath)) {
          throw new Error(`OpenHands conversation ${threadId} belongs to ${conversation.workspacePath}.`);
        }
        await assertCurrent?.();
      } catch (error) {
        throw new EndpointDeliveryNotSentError(error);
      }
      try {
        await client.sendMessage(threadId, buildOpenHandsMessageBody(prompt), { signal });
      } catch (error) {
        if (error instanceof OpenHandsServerError && error.uncertain) {
          throw Object.assign(new Error(error.message, { cause: error }), { code: "AGENT_DELIVERY_UNCONFIRMED", sessionId: threadId });
        }
        if (error instanceof OpenHandsServerError) throw new EndpointDeliveryNotSentError(error);
        throw error;
      }
      return { threadId, action: "started" as const, openedThread: false, transport: "http" as const, acceptedBy: "openhands_agent_server" };
    }
  };
}
