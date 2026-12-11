import { filterNativeAgentThreads, type AgentNativeOperation } from "@rabiroute/host-api/agentAdapters/managerNativeOperations";
import { EndpointDeliveryNotSentError } from "@rabiroute/host-api/agentRequests/deliveryFailure";
import type { NativeOwnerDelivery } from "@rabiroute/host-api/agentRequests/nativeOwnerDelivery";
import { crushProjectCandidates, deliverCrush } from "./crushCli.js";
import { sameCrushPath } from "./crushPaths.js";
import { locateCrushSession, readCrushHistory, readCrushSessionDatabase, type CrushSessionRow } from "./crushSessions.js";

type Send = { threadId: string; prompt: string; cwd?: string; imagePaths?: string[] };

function summary(row: CrushSessionRow) {
  return { id: row.id, title: row.title, cwd: row.projectPath, updatedAt: row.updatedAt,
    ...(row.parentThreadId ? { parentThreadId: row.parentThreadId, readOnly: true } : {}) };
}

export function createCrushNativeThreads(options: { projectsFile?: string; read?: typeof readCrushSessionDatabase; send?: typeof deliverCrush } = {}): Record<string, AgentNativeOperation> {
  const candidates = (projectPath?: string) => crushProjectCandidates({ projectPath, projectsFile: options.projectsFile });
  const readDatabase = options.read ?? readCrushSessionDatabase;
  async function read(threadId: string) {
    const session = await locateCrushSession(threadId, candidates(), readDatabase, true);
    if (session.state === "missing") throw Object.assign(new Error("当前设备找不到该 Crush 会话。"), { code: "CRUSH_SESSION_NOT_FOUND", statusCode: 404 });
    if (session.state === "unavailable") throw Object.assign(new Error(session.error), { code: "CRUSH_SESSION_UNAVAILABLE", statusCode: 503 });
    return session.row;
  }
  async function send(input: Send, signal?: AbortSignal, authorize?: () => void | Promise<void>) {
    let dispatched = false;
    try {
      signal?.throwIfAborted();
      const session = await read(input.threadId);
      if (session.parentThreadId) throw new Error("Crush 子会话支持读取，请向主会话发送消息。");
      if (input.cwd && !sameCrushPath(input.cwd, session.projectPath)) throw new Error("指定目录与 Crush 原会话的项目目录不一致。");
      if (input.imagePaths?.length) throw new Error("Crush 会话目前支持文本消息，附件可在原端发送。");
      const receipt = await (options.send ?? deliverCrush)({ sessionId: session.id, projectPath: session.projectPath, message: input.prompt }, {
        projectsFile: options.projectsFile, exactWorkspace: true, async beforeDispatch() {
          signal?.throwIfAborted();
          await authorize?.();
          dispatched = true;
        }
      });
      if (receipt.sessionId !== session.id || !sameCrushPath(receipt.projectPath, session.projectPath)) throw new Error("Crush 原会话回执不匹配。");
      return { threadId: session.id, action: "started" as const, transport: "process" as const, openedThread: false, acceptedBy: "crush_cli_session" };
    } catch (error) {
      if (!dispatched) throw new EndpointDeliveryNotSentError(error);
      if (error instanceof Error && "code" in error && error.code === "CRUSH_CLI_MISSING") throw new EndpointDeliveryNotSentError(error);
      throw Object.assign(new Error(`Crush 投递待确认。请核对原会话 ${input.threadId}。${error instanceof Error ? ` ${error.message}` : ""}`, { cause: error }),
        { code: "AGENT_DELIVERY_UNCONFIRMED" });
    }
  }
  return {
    async "threads.list"(input, invocation) {
      const items = [];
      const duplicateIds = new Set<string>();
      const seen = new Set<string>();
      let failure: string | undefined;
      let scanned = 0;
      for (const candidate of candidates()) {
        invocation?.signal?.throwIfAborted();
        const result = await readDatabase(candidate.dataDir, candidate.projectPath);
        if (!result.ok) { failure ??= result.error; continue; }
        ++scanned;
        for (const row of result.rows) {
          if (seen.has(row.id)) duplicateIds.add(row.id);
          seen.add(row.id);
          items.push(summary(row));
        }
      }
      if (!scanned && failure) throw Object.assign(new Error(failure), { code: "CRUSH_SESSION_UNAVAILABLE", statusCode: 503 });
      return filterNativeAgentThreads(items.filter(item => !duplicateIds.has(item.id)), input);
    },
    async "threads.members"(input, invocation) {
      invocation?.signal?.throwIfAborted();
      const parent = await read(input.parentThreadId);
      const result = await readDatabase(parent.dataDir, parent.projectPath, { databasePath: parent.databasePath, parentThreadId: parent.id });
      if (!result.ok) throw Object.assign(new Error(result.error), { code: "CRUSH_SESSION_UNAVAILABLE", statusCode: 503 });
      return filterNativeAgentThreads(result.rows.map(summary), input);
    },
    async "threads.read"({ threadId }: { threadId: string }) { return summary(await read(threadId)); },
    async "threads.history"({ sessionId, cursor, limit = 100 }: { sessionId: string; cursor?: string; limit?: number }) {
      return readCrushHistory(await read(sessionId), cursor, Math.max(1, Math.min(200, Math.floor(limit))));
    },
    "threads.send": (input: Send, invocation) => send(input, invocation?.signal, invocation?.assertCurrent),
    "endpoint.execute"(_payload, invocation) {
      const args = invocation?.nativeArgs as [NativeOwnerDelivery, unknown, () => void | Promise<void>] | undefined;
      if (!args) throw new Error("Crush 缺少原会话投递上下文。");
      const [delivery, , authorize] = args;
      const { cwd, localImages } = delivery.executionOptions;
      return send({ threadId: delivery.target.sessionId, prompt: delivery.prompt, cwd,
        imagePaths: localImages?.map(image => image.path) }, invocation?.signal, authorize);
    }
  };
}
