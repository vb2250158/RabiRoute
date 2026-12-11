import { EndpointDeliveryNotSentError } from "@rabiroute/host-api/agentRequests/deliveryFailure";
import { deliverOpenClawAgent, gatewayUrlFromEnvironment, openClawCommandTimeout, parseAgentJson,
  parseSessionsJson, processTimeoutFor, runNodeOpenClawCli, type OpenClawCliRunner } from "./openclawCli.js";
import { locateOpenClawRuntime, type OpenClawRuntimeLayout } from "./openclawRuntime.js";
import { openClawFailureError, summarizeRaw } from "./openclawErrors.js";

type OpenClawHistoryMessage = {
  role?: string;
  content?: string | { type?: string; text?: string }[];
  timestamp?: number;
  __openclaw?: { id?: string; seq?: number };
};

export function createOpenClawThreads(options: { layout?: OpenClawRuntimeLayout; runner?: OpenClawCliRunner; env?: NodeJS.ProcessEnv } = {}) {
  function owner() {
    const env = options.env ?? process.env;
    const layout = options.layout ?? locateOpenClawRuntime({ env });
    if (!layout.installed) throw openClawFailureError("OPENCLAW_NOT_INSTALLED");
    if (!layout.unpacked) throw openClawFailureError("OPENCLAW_RUNTIME_NOT_UNPACKED");
    const override = env.RABIROUTE_OPENCLAW_GATEWAY_URL?.trim();
    const nativeUrl = gatewayUrlFromEnvironment({ ...env, RABIROUTE_OPENCLAW_GATEWAY_URL: undefined }, layout);
    return { layout, env: override && override !== nativeUrl ? { ...env, OPENCLAW_GATEWAY_URL: override } : env,
      runner: options.runner ?? runNodeOpenClawCli };
  }

  async function request(connection: ReturnType<typeof owner>, method: string, params: Record<string, string | number>) {
    const timeout = Math.min(30_000, openClawCommandTimeout(connection.env));
    const result = await connection.runner(connection.layout, {
      args: ["gateway", "call", method, "--params", JSON.stringify(params), "--json", "--timeout", String(timeout)],
      timeoutMs: processTimeoutFor(timeout), env: connection.env
    });
    const value = parseAgentJson(result.stdout);
    if (result.timedOut || result.code !== 0 || !value || value.ok === false) {
      throw new Error(`OpenClaw Gateway ${method} failed: ${summarizeRaw(result.stderr || result.stdout) || "no JSON response"}`);
    }
    return value;
  }

  async function resolve(connection: ReturnType<typeof owner>, threadId: string): Promise<string> {
    if (!threadId) throw new Error("An exact OpenClaw session ID is required.");
    const response = await request(connection, "sessions.resolve", { sessionId: threadId });
    if (response.ok !== true || typeof response.key !== "string" || !response.key.trim()) {
      throw new Error(`OpenClaw Gateway could not resolve the original session ${threadId}.`);
    }
    return response.key;
  }

  return {
    async list({ query, limit, offset }: { query: string; limit: number; offset: number }) {
      const result = await request(owner(), "sessions.list", { limit: Math.max(200, limit + offset) });
      if (!Array.isArray(result.sessions)) throw new Error("OpenClaw Gateway did not return a session list.");
      return parseSessionsJson(JSON.stringify(result))
        .filter(item => `${item.sessionId}\n${item.name}`.toLowerCase().includes(query.trim().toLowerCase()))
        .slice(offset, offset + limit)
        .map(item => ({ id: item.sessionId, title: item.name, updatedAt: item.updatedAt }));
    },
    async read(threadId: string) {
      return { id: threadId, title: await resolve(owner(), threadId) };
    },
    async history({ sessionId, cursor, limit }: { sessionId: string; cursor?: string; limit?: number }) {
      const connection = owner();
      const sessionKey = await resolve(connection, sessionId);
      const offset = cursor === undefined ? 0 : Number(cursor);
      if (!Number.isSafeInteger(offset) || offset < 0) throw new Error("Invalid OpenClaw history cursor.");
      const result = await request(connection, "chat.history", { sessionKey, limit: Math.min(100, Math.max(1, limit ?? 50)), ...(offset ? { offset } : {}) });
      if (result.sessionId !== sessionId || !Array.isArray(result.messages)) {
        throw new Error("OpenClaw Gateway history does not belong to the requested session.");
      }
      const messages: OpenClawHistoryMessage[] = result.messages;
      const entries = messages.flatMap(message => {
        const role = message?.role;
        if (role !== "user" && role !== "assistant") return [];
        const content = typeof message.content === "string" ? message.content : (Array.isArray(message.content) ? message.content : [])
          .filter(part => part?.type === "text" && typeof part.text === "string").map(part => part.text).join("\n");
        if (!content.trim()) return [];
        const nativeSequence = message.__openclaw?.seq;
        const timestamp = typeof message.timestamp === "number" && Number.isFinite(message.timestamp) ? message.timestamp : undefined;
        const sequence = Number.isSafeInteger(nativeSequence) ? nativeSequence : timestamp;
        if (sequence === undefined || !Number.isSafeInteger(sequence)) throw new Error("OpenClaw Gateway returned a history message without a sequence or timestamp.");
        return [{ sequence, record: { type: "message", id: message.__openclaw?.id, role, content,
          timestamp: timestamp === undefined ? undefined : new Date(timestamp).toISOString() } }];
      });
      const next = result.nextOffset;
      return { source: "openclaw-gateway-history", sessionId, entries: entries.sort((a, b) => a.sequence - b.sequence), direction: "older" as const,
        nextCursor: result.hasMore === true && typeof next === "number" && next > offset ? String(next) : undefined };
    },
    async send({ threadId, prompt, deliveryId }: { threadId: string; prompt: string; deliveryId?: string }, assertAuthorized?: () => void | Promise<void>) {
      if (!threadId) throw new EndpointDeliveryNotSentError(new Error("An exact OpenClaw session ID is required."));
      const connection = owner();
      // The existing delivery path resolves this same ID immediately before the
      // turn, and verifies the terminal receipt from the Gateway.
      await assertAuthorized?.();
      await deliverOpenClawAgent({ ...connection, sessionId: threadId, message: prompt, deliveryId });
      return { threadId, action: "started" as const, openedThread: false, transport: "process" as const, acceptedBy: "openclaw_gateway" };
    }
  };
}
