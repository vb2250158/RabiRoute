import type { AgentThreadSummary } from "@rabiroute/host-api/agentThreads";
import { filterNativeAgentThreads, pageNativeAgentThreadMessages, type AgentOwnedManager } from "@rabiroute/host-api/agentAdapters/managerNativeOperations";
import { normalizeComparablePath } from "@rabiroute/host-api/agentAdapters/managerScanShared";
import { deliverGoose, GooseCliError, gooseDeliveryConfiguration, gooseProbeTimeoutMs, spawnGoose } from "./gooseCli.js";
import { assertSafeGooseSessionId, resolveGooseLaunch } from "./gooseContract.js";
import { discoverGoose } from "./gooseDiscovery.js";

/** The CLI exports the native Session object, including the original workspace and conversation. */
export function parseGooseThreadExport(text: string, sessionId: string) {
  let exported;
  try { exported = JSON.parse(text); }
  catch { throw new Error("goose returned an unreadable native session export."); }
  if (exported?.id !== sessionId) throw new Error("goose returned a different session from the one requested.");
  const summary: AgentThreadSummary = {
    id: sessionId,
    title: typeof exported.name === "string" ? exported.name : sessionId,
    cwd: typeof exported.working_dir === "string" ? exported.working_dir : undefined,
    updatedAt: typeof exported.updated_at === "string" ? exported.updated_at : undefined,
    archived: Boolean(exported.archived_at)
  };
  const conversation = exported.conversation;
  const messages: unknown = Array.isArray(conversation) ? conversation : conversation?.messages;
  if (conversation != null && !Array.isArray(messages)) throw new Error("This goose conversation export format is unsupported.");
  const entries = (Array.isArray(messages) ? messages : []).flatMap((row, index) => {
    if ((row?.role !== "user" && row?.role !== "assistant") || row.metadata?.userVisible === false || row.metadata?.user_visible === false) return [];
    const role: "user" | "assistant" = row.role;
    const parts: unknown = row.content;
    const content = Array.isArray(parts) ? parts.flatMap(part => part?.type === "text" && typeof part.text === "string" ? [part.text] : []).join("\n") : "";
    if (!content.trim()) return [];
    const date = typeof row.created === "number" ? new Date(row.created < 1_000_000_000_000 ? row.created * 1000 : row.created) : undefined;
    const timestamp = date && Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
    return [{ sequence: index + 1, record: { type: "message" as const, role, content, timestamp } }];
  });
  return { summary, entries };
}

async function exportGooseThread(sessionId: string) {
  const id = assertSafeGooseSessionId(sessionId);
  const { bin } = gooseDeliveryConfiguration();
  const { command } = resolveGooseLaunch({ configuredBin: bin });
  const result = await spawnGoose({ command, args: ["session", "export", "--session-id", id, "--format", "json"], timeoutMs: gooseProbeTimeoutMs() });
  if (result.timedOut) throw new Error("goose session export timed out.");
  if (result.code !== 0) throw new Error("goose could not export the requested session. Check that the same session opens in goose.");
  return parseGooseThreadExport(result.stdout, id);
}

export function createGooseNativeThreadOperations(readOnly: () => boolean): AgentOwnedManager["operations"] {
  return {
    "threads.list": async (input, invocation) => {
      invocation?.assertCurrent?.();
      const discovery = await discoverGoose({ runner: spawnGoose, bin: gooseDeliveryConfiguration().bin, includeVersion: false, allCliSessions: true, signal: invocation?.signal });
      invocation?.assertCurrent?.();
      return filterNativeAgentThreads(discovery.sessions.map(session => ({
        id: session.id, title: session.name, cwd: session.workingDir, updatedAt: session.updatedAt
      })), input);
    },
    "threads.read": async ({ threadId }, invocation) => {
      invocation?.assertCurrent?.();
      const thread = await exportGooseThread(threadId);
      invocation?.assertCurrent?.();
      return thread.summary;
    },
    "threads.history": async ({ sessionId, cursor, limit }, invocation) => {
      invocation?.assertCurrent?.();
      const thread = await exportGooseThread(sessionId);
      invocation?.assertCurrent?.();
      return pageNativeAgentThreadMessages(sessionId, "goose-cli-native-export", thread.entries, { cursor, limit });
    },
    "threads.send": async ({ threadId, prompt, cwd, imagePaths }, invocation) => {
      const assertCurrent = () => {
        invocation?.signal?.throwIfAborted();
        invocation?.assertCurrent?.();
        if (readOnly()) throw new Error("Manager is read-only.");
      };
      assertCurrent();
      if (imagePaths?.length) throw new Error("goose session delivery currently accepts text.");
      const { summary } = await exportGooseThread(threadId);
      if (!summary.cwd || summary.archived || normalizeComparablePath(summary.cwd) !== normalizeComparablePath(cwd)) {
        throw new Error("goose session is unavailable in the selected workspace.");
      }
      const receipt = await deliverGoose({ ...gooseDeliveryConfiguration(), sessionId: threadId, directory: summary.cwd, message: prompt }, { assertCurrent })
        .catch(error => {
          if (error instanceof GooseCliError && (error.code === "GOOSE_TIMEOUT" || error.code === "GOOSE_OUTPUT_UNREADABLE")) {
            throw Object.assign(new Error("goose delivery is unconfirmed. Check the original session.", { cause: error }), { code: "AGENT_DELIVERY_UNCONFIRMED", sessionId: threadId });
          }
          throw error;
        });
      return { threadId: receipt.sessionId, acceptedBy: "goose_cli", transport: "process" as const };
    }
  };
}
