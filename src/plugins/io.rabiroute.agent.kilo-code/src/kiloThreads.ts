import type { AgentThreadSummary } from "@rabiroute/host-api/agentThreads";
import { EndpointDeliveryNotSentError } from "@rabiroute/host-api/agentRequests/deliveryFailure";
import { exportKiloSession, notifyKilo, readKiloSessionList } from "./kiloCli.js";
import { normalizeKiloPath } from "./kiloSessions.js";

type KiloExport = {
  info?: { id?: string; title?: string; directory?: string; time?: { updated?: number } };
  messages?: { info?: { sessionID?: string; role?: string; time?: { created?: number } };
    parts?: { type?: string; text?: string; synthetic?: boolean }[] }[];
};

function iso(ms: unknown): string | undefined {
  return typeof ms === "number" && Number.isFinite(new Date(ms).getTime()) ? new Date(ms).toISOString() : undefined;
}

export function createKiloThreads(deps = { exportSession: exportKiloSession, listSessions: readKiloSessionList, notify: notifyKilo }) {
  async function readNative(threadId: string) {
    const exported = await deps.exportSession(threadId) as KiloExport | undefined;
    if (exported?.info?.id !== threadId || !Array.isArray(exported.messages)) {
      throw new Error(`Kilo Code did not return the requested session ${threadId}.`);
    }
    const thread: AgentThreadSummary = {
      id: threadId, title: exported.info.title || threadId, cwd: exported.info.directory, updatedAt: iso(exported.info.time?.updated)
    };
    return { thread, messages: exported.messages };
  }

  return {
    async list({ query, limit, offset, allowedWorkspaces }: { query: string; limit: number; offset: number; allowedWorkspaces: string[] }) {
      const result = await deps.listSessions({ limit: Math.max(200, offset + limit) });
      if (!result.ok) throw new Error(result.error);
      const needle = query.trim().toLowerCase();
      const workspaces = new Set(allowedWorkspaces.map(normalizeKiloPath));
      return result.records.filter(item => !workspaces.size || workspaces.has(normalizeKiloPath(item.workspace)))
        .filter(item => `${item.sessionId}\n${item.name}\n${item.workspace}`.toLowerCase().includes(needle))
        .slice(offset, offset + limit)
        .map(item => ({ id: item.sessionId, title: item.name || item.sessionId, cwd: item.workspace, updatedAt: item.updatedAt,
          status: item.status === "busy" ? "running" : item.status }));
    },
    async read(threadId: string) { return (await readNative(threadId)).thread; },
    async history({ sessionId, cursor, limit }: { sessionId: string; cursor?: string; limit?: number }) {
      const { messages } = await readNative(sessionId);
      const end = cursor === undefined ? messages.length : Number(cursor);
      if (!Number.isSafeInteger(end) || end < 0 || end > messages.length) throw new Error("Invalid Kilo Code history cursor.");
      const entries = [];
      let start = end;
      while (start > 0 && entries.length < (limit ?? 50)) {
        const message = messages[--start];
        const role = message?.info?.role;
        if ((role !== "user" && role !== "assistant") || message.info?.sessionID !== sessionId || !Array.isArray(message.parts)) continue;
        const content = message.parts.filter(part => part?.type === "text" && !part.synthetic && typeof part.text === "string")
          .map(part => part.text).join("\n");
        if (content.trim()) entries.push({ sequence: start + 1, record: { type: "message", role, content, timestamp: iso(message.info?.time?.created) } });
      }
      return { source: "kilo-code-native-export", sessionId, entries: entries.reverse(), direction: "older" as const, nextCursor: start > 0 ? String(start) : undefined };
    },
    async send({ threadId, prompt, cwd }: { threadId: string; prompt: string; cwd?: string }, assertAuthorized?: () => void | Promise<void>) {
      let workspace: string;
      try {
        const { thread } = await readNative(threadId);
        if (!thread.cwd || (cwd && normalizeKiloPath(cwd) !== normalizeKiloPath(thread.cwd))) {
          throw new Error(`Kilo Code session ${threadId} does not belong to the requested workspace.`);
        }
        workspace = thread.cwd;
        await assertAuthorized?.();
      } catch (error) {
        throw new EndpointDeliveryNotSentError(error);
      }
      try { await deps.notify(prompt, { sessionId: threadId, cwd: workspace }); }
      catch (error) {
        if ((error as { code?: string })?.code === "timeout") {
          throw Object.assign(new Error("Kilo Code CLI 超时。请在原会话核对本次消息。", { cause: error }), {
            code: "AGENT_DELIVERY_UNCONFIRMED", sessionId: threadId
          });
        }
        throw error;
      }
      return { threadId, action: "started" as const, openedThread: false, transport: "process" as const, acceptedBy: "kilo_code_cli" };
    }
  };
}
