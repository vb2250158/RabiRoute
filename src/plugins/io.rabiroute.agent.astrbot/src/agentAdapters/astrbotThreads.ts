import { EndpointDeliveryNotSentError } from "@rabiroute/host-api/agentRequests/deliveryFailure";
import { connectAstrBotChatUi, notifyAstrbot } from "./astrbotAdapter.js";
import { fetchAstrbotJson, scanAstrbotViaDashboardApi } from "./astrbotManagerApi.js";

type ChatUiOwner = Awaited<ReturnType<typeof connectAstrBotChatUi>>;
type ChatUiSession = {
  session?: { session_id?: string; platform_id?: string; display_name?: string; updated_at?: string };
  history?: { id?: number | string; created_at?: string; content?: { type?: string;
    message?: string | { type?: string; text?: string; chain_type?: string }[] } }[];
};

function requestSignal(signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(15_000);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

export function createAstrBotThreads() {
  async function exact(owner: ChatUiOwner, sessionId: string, signal: AbortSignal) {
    if (!sessionId || sessionId !== sessionId.trim()) throw new Error("An exact AstrBot ChatUI session ID is required.");
    const url = `${owner.baseUrl}/api/chat/get_session?session_id=${encodeURIComponent(sessionId)}`;
    const result = await fetchAstrbotJson<ChatUiSession>(url, owner.token, signal);
    if (result?.session?.session_id !== sessionId || result.session.platform_id !== "webchat") {
      throw new Error(`AstrBot Dashboard did not return the requested WebChat session ${sessionId}.`);
    }
    return { thread: { id: sessionId, title: result.session.display_name || sessionId, updatedAt: result.session.updated_at }, history: result.history };
  }

  return {
    async list({ query, limit, offset }: { query: string; limit: number; offset: number }, signal?: AbortSignal) {
      const active = requestSignal(signal);
      const owner = await connectAstrBotChatUi(active);
      const catalog = await scanAstrbotViaDashboardApi(owner.baseUrl, owner.username, owner.token, active);
      if (catalog.source !== "api") throw new Error("AstrBot Dashboard does not expose the WebChat session catalog.");
      const needle = query.trim().toLowerCase();
      return catalog.sessions.filter(item => `${item.id}\n${item.name}`.toLowerCase().includes(needle))
        .sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "")).slice(offset, offset + limit)
        .flatMap(item => item.id ? [{ id: item.id, title: item.name || item.id, updatedAt: item.updatedAt }] : []);
    },
    async read(threadId: string, signal?: AbortSignal) {
      const active = requestSignal(signal);
      return (await exact(await connectAstrBotChatUi(active), threadId, active)).thread;
    },
    async history({ sessionId, cursor, limit }: { sessionId: string; cursor?: string; limit?: number }, signal?: AbortSignal) {
      const active = requestSignal(signal);
      const { history } = await exact(await connectAstrBotChatUi(active), sessionId, active);
      if (!Array.isArray(history)) throw new Error("AstrBot Dashboard returned no native ChatUI history array.");
      const before = cursor === undefined ? Number.MAX_SAFE_INTEGER : Number(cursor);
      if (!Number.isSafeInteger(before) || before < 1) throw new Error("Invalid AstrBot history cursor.");
      const matches = history.flatMap(message => {
        const sequence = Number(message?.id);
        const role = message?.content?.type === "user" ? "user" : message?.content?.type === "bot" ? "assistant" : undefined;
        if (!role || !Number.isSafeInteger(sequence) || sequence <= 0 || sequence >= before) return [];
        const parts = message.content?.message;
        const content = typeof parts === "string" ? parts : (Array.isArray(parts) ? parts : [])
          .filter(part => part?.type === "plain" && typeof part.text === "string"
            && !["tool_call", "tool_call_result", "reasoning", "agent_stats"].includes(part.chain_type ?? ""))
          .map(part => part.text).join("\n");
        return content.trim() ? [{ sequence, record: { type: "message", role, content, timestamp: message.created_at } }] : [];
      }).sort((a, b) => a.sequence - b.sequence);
      const pageSize = Math.min(100, Math.max(1, limit ?? 50));
      const entries = matches.slice(-pageSize);
      return { source: "astrbot-dashboard-webchat", sessionId, entries, direction: "older" as const,
        nextCursor: matches.length > pageSize ? String(entries[0].sequence) : undefined };
    },
    async send({ threadId, prompt }: { threadId: string; prompt: string }, signal?: AbortSignal, assertAuthorized?: () => void | Promise<void>) {
      let owner: ChatUiOwner;
      try {
        const active = requestSignal(signal);
        owner = await connectAstrBotChatUi(active);
        await exact(owner, threadId, active);
      } catch (error) { throw new EndpointDeliveryNotSentError(error); }
      await notifyAstrbot(prompt, threadId, { owner, signal, assertAuthorized });
      return { threadId, action: "started" as const, openedThread: false, transport: "http" as const, acceptedBy: "astrbot_dashboard_chatui" };
    }
  };
}
