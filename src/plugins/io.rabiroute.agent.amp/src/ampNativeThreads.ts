import { randomBytes } from "node:crypto";
import type { AgentThreadSummary } from "@rabiroute/host-api/agentThreads";
import { filterNativeAgentThreads, pageNativeAgentThreadMessages, type AgentOwnedManager, type NativeThreadMessageEntry } from "@rabiroute/host-api/agentAdapters/managerNativeOperations";
import { getTimeoutMs } from "@rabiroute/host-api/shared/timeoutSettings";
import { normalizeAmpThreadId } from "./ampContract.js";

const apiRoot = "https://ampcode.com/api/v2";

function threadSummary(row: { id?: unknown; title?: unknown; updatedAt?: unknown; archived?: unknown }): AgentThreadSummary | undefined {
  const id = normalizeAmpThreadId(row?.id);
  if (id) return {
    id,
    title: typeof row.title === "string" && row.title.trim() ? row.title : id,
    updatedAt: typeof row.updatedAt === "string" ? row.updatedAt : undefined,
    archived: row.archived === true
  };
}

function messageEntry(row: any, index: number): NativeThreadMessageEntry | undefined {
  const role = row?.role;
  if (role !== "user" && role !== "assistant") return;
  const parts: unknown = row.content;
  const content = typeof parts === "string" ? parts : Array.isArray(parts)
    ? parts.flatMap(part => part?.type === "text" && typeof part.text === "string" ? [part.text] : []).join("\n") : "";
  if (content.trim()) return { sequence: index + 1, record: {
    type: "message", role, content,
    ...(typeof row.messageID === "string" ? { id: row.messageID } : {}),
    ...(typeof row.createdAt === "string" ? { timestamp: row.createdAt } : {})
  } };
}

export function createAmpNativeThreadOperations(readOnly: () => boolean, dependencies: {
  fetch?: typeof fetch;
  token?: () => string | undefined;
} = {}): AgentOwnedManager["operations"] {
  const transport = dependencies.fetch ?? fetch;
  const readToken = dependencies.token ?? (() => process.env.AMP_API_KEY?.trim());
  const getToken = () => {
    const token = readToken();
    if (!token) throw Object.assign(new Error("Amp Agent Services needs an AMP_API_KEY personal access token with thread scopes."), { statusCode: 503 });
    return token;
  };

  const request = async (path: string, token: string, signal?: AbortSignal, body?: Record<string, unknown>) => {
    const timeout = AbortSignal.timeout(getTimeoutMs("agent.amp.nativeApi", 15_000));
    const response = await transport(`${apiRoot}${path}`, {
      method: body ? "POST" : "GET",
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      redirect: "error",
      ...(body ? { body: JSON.stringify(body) } : {})
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      const message = response.status === 401 || response.status === 403
        ? "Amp did not authorize this action. Check the personal access token and native thread scopes."
        : `Amp thread API returned HTTP ${response.status}.`;
      throw Object.assign(new Error(message), { statusCode: response.status });
    }
    try { return { status: response.status, data: await response.json() }; }
    catch { throw new Error("Amp native API returned an unreadable response."); }
  };

  const threadPath = (id: string) => {
    if (!id || normalizeAmpThreadId(id) !== id) throw new Error("Amp requires the original full thread ID.");
    return `/threads/${encodeURIComponent(id)}`;
  };

  const readPages = async (path: string, field: "threads" | "messages", token: string, signal?: AbortSignal) => {
    const rows: any[] = [];
    const cursors = new Set<string>();
    let cursor: string | undefined;
    do {
      const query = new URLSearchParams({ limit: "50", ...(cursor ? { cursor } : {}) });
      const { data } = await request(`${path}?${query}`, token, signal);
      if (!Array.isArray(data?.[field])) throw new Error(`Amp returned an unsupported ${field} response.`);
      rows.push(...data[field]);
      cursor = typeof data.nextCursor === "string" && data.nextCursor ? data.nextCursor : undefined;
      if (cursor && cursors.has(cursor)) throw new Error("Amp repeated a native page cursor.");
      if (cursor) cursors.add(cursor);
    } while (cursor);
    return rows;
  };

  return {
    "threads.list": async (input, invocation) => {
      invocation?.assertCurrent?.();
      const rows = await readPages("/user/threads", "threads", getToken(), invocation?.signal);
      const summaries = new Map<string, AgentThreadSummary>();
      for (const row of rows) {
        const summary = threadSummary(row);
        if (summary && !summaries.has(summary.id)) summaries.set(summary.id, summary);
      }
      return filterNativeAgentThreads([...summaries.values()], input);
    },
    "threads.read": async ({ threadId }, invocation) => {
      invocation?.assertCurrent?.();
      const { data } = await request(`${threadPath(threadId)}/metadata`, getToken(), invocation?.signal);
      const summary = threadSummary(data);
      if (summary?.id !== threadId) throw new Error("Amp returned a different thread from the one requested.");
      return summary;
    },
    "threads.history": async ({ sessionId, cursor, limit }, invocation) => {
      invocation?.assertCurrent?.();
      const rows = await readPages(`${threadPath(sessionId)}/messages`, "messages", getToken(), invocation?.signal);
      const entries = rows.map(messageEntry).filter((entry): entry is NativeThreadMessageEntry => entry !== undefined);
      return pageNativeAgentThreadMessages(sessionId, "amp-native-api", entries, { cursor, limit });
    },
    "threads.send": async ({ threadId, prompt, imagePaths, cwd }, invocation) => {
      invocation?.assertCurrent?.();
      invocation?.signal?.throwIfAborted();
      if (readOnly()) throw new Error("Manager is read-only.");
      if (cwd) throw new Error("Amp Agent Services does not accept a local workspace directory.");
      if (imagePaths?.length) throw new Error("Amp native API session delivery accepts text.");
      const path = `${threadPath(threadId)}/messages`;
      const token = getToken();
      const alphabet = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
      const messageID = `M-${[...randomBytes(22)].map(byte => alphabet[byte % alphabet.length]).join("")}`;
      let receipt;
      try {
        receipt = await request(path, token, invocation?.signal, { message: prompt, messageID });
      } catch (error) {
        const statusCode = (error as { statusCode?: number }).statusCode;
        if (statusCode && statusCode >= 400 && statusCode < 500 && statusCode !== 408) throw error;
        throw Object.assign(new Error(`Amp delivery is unconfirmed. Check message ${messageID} in the original thread.`), { code: "AGENT_DELIVERY_UNCONFIRMED", sessionId: threadId, nativeReceiptId: messageID });
      }
      if (receipt.status !== 202 || receipt.data?.thread?.id !== threadId || receipt.data?.messageID !== messageID) {
        throw Object.assign(new Error(`Amp did not return a matching acceptance for message ${messageID}.`), { code: "AGENT_DELIVERY_UNCONFIRMED", sessionId: threadId, nativeReceiptId: messageID });
      }
      return { threadId, nativeReceiptId: messageID, action: "started", openedThread: false, acceptedBy: "amp_native_api", transport: "http" as const };
    }
  };
}
