import { createReadStream } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import {
  filterNativeAgentThreads, pageNativeAgentThreadMessages, type NativeThreadMessageEntry
} from "@rabiroute/host-api/agentAdapters/managerNativeOperations";
import { EndpointDeliveryNotSentError } from "@rabiroute/host-api/agentRequests/deliveryFailure";
import type { AgentThreadSummary } from "@rabiroute/host-api/agentThreads";
import type { AgentAdapterInvocation } from "@rabiroute/plugin-sdk";
import { windsurfTranscriptDirectory } from "./windsurfDiscovery.js";

const transcriptName = /^([A-Za-z0-9_-]+)\.jsonl$/;
const manualOnly = () => {
  throw new EndpointDeliveryNotSentError("Windsurf publishes Cascade history through its transcript hook. Send the prompt directly in the original Cascade conversation.");
};

function missingTranscript(): Error {
  return Object.assign(new Error("The Windsurf transcript is no longer present. Check the Cascade transcript hook and reopen the original conversation."), {
    code: "WINDSURF_TRANSCRIPT_NOT_FOUND", statusCode: 404
  });
}

async function* readTranscript(file: string, threadId: string, signal?: AbortSignal): AsyncGenerator<NativeThreadMessageEntry> {
  signal?.throwIfAborted();
  const source = createReadStream(file, { encoding: "utf8", signal });
  const lines = createInterface({ input: source, crlfDelay: Infinity });
  let streamError: Error | undefined;
  lines.on("error", error => { streamError = error; });
  try {
    let sequence = 0;
    for await (const line of lines) {
      signal?.throwIfAborted();
      sequence++;
      let step;
      try { step = JSON.parse(line); } catch { continue; } // The native hook can be replacing the final line.
      if (step?.status !== "done" || (step.trajectory_id !== undefined && step.trajectory_id !== threadId)) continue;
      const meta = {
        ...(typeof step.id === "string" && step.id ? { id: step.id } : {}),
        ...(typeof step.timestamp === "string" && Number.isFinite(Date.parse(step.timestamp)) ? { timestamp: step.timestamp } : {})
      };
      if (step.type === "user_input" && typeof step.user_input?.user_response === "string" && step.user_input.user_response.trim()) {
        yield { sequence, record: { ...meta, type: "message", role: "user", content: step.user_input.user_response } };
      } else if (step.type === "planner_response" && typeof step.planner_response?.response === "string" && step.planner_response.response.trim()) {
        yield { sequence, record: { ...meta, type: "message", role: "assistant", content: step.planner_response.response } };
      }
    }
    if (streamError) throw streamError;
  } finally {
    lines.close();
    source.destroy();
  }
}

/** Cascade's documented JSONL exports belong to trajectory IDs, not to an IDE window or its cwd. */
export function createWindsurfNativeThreads(directory = windsurfTranscriptDirectory(), lifetime?: AbortSignal) {
  function check(invocation?: AgentAdapterInvocation) {
    lifetime?.throwIfAborted();
    invocation?.signal?.throwIfAborted();
    invocation?.assertCurrent?.();
  }

  function signalFor(invocation?: AgentAdapterInvocation) {
    return lifetime && invocation?.signal ? AbortSignal.any([lifetime, invocation.signal]) : lifetime ?? invocation?.signal;
  }
  async function locate(threadId: string) {
    const name = `${threadId}.jsonl`;
    if (!transcriptName.test(name)) throw missingTranscript();
    const file = path.join(directory, name);
    const stats = await lstat(file).catch(error => {
      if (error.code === "ENOENT") throw missingTranscript();
      throw error;
    });
    if (!stats.isFile()) throw missingTranscript();
    return { file, updatedAt: stats.mtime.toISOString() };
  }

  async function read(threadId: string, invocation?: AgentAdapterInvocation): Promise<AgentThreadSummary> {
    check(invocation);
    const { file, updatedAt } = await locate(threadId);
    let title = threadId;
    for await (const { record } of readTranscript(file, threadId, signalFor(invocation))) {
      if (record.role !== "user") continue;
      title = record.content.trim().replace(/\s+/g, " ").slice(0, 130);
      break;
    }
    check(invocation);
    return { id: threadId, title, updatedAt, readOnly: true };
  }

  return {
    "threads.list": async (input: Parameters<typeof filterNativeAgentThreads>[1], invocation?: AgentAdapterInvocation) => {
      check(invocation);
      const files = await readdir(directory, { withFileTypes: true }).catch(error => {
        if (error.code === "ENOENT") return [];
        throw error;
      });
      const sessions: AgentThreadSummary[] = [];
      // The hook may rotate or briefly lock one file. Keep other conversations readable.
      const batchSize = 8;
      for (let index = 0; index < files.length; index += batchSize) {
        const batch = await Promise.all(files.slice(index, index + batchSize).map(async file => {
          const id = file.isFile() && transcriptName.exec(file.name)?.[1];
          if (!id) return;
          try { return await read(id, invocation); }
          catch (error) {
            check(invocation);
            if (!["WINDSURF_TRANSCRIPT_NOT_FOUND", "ENOENT", "EACCES", "EPERM", "EBUSY"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
          }
        }));
        for (const item of batch) if (item) sessions.push(item);
      }
      check(invocation);
      return filterNativeAgentThreads(sessions, input);
    },
    "threads.read": ({ threadId }: { threadId: string }, invocation?: AgentAdapterInvocation) => read(threadId, invocation),
    "threads.history": async ({ sessionId, cursor, limit }: { sessionId: string; cursor?: string; limit?: number }, invocation?: AgentAdapterInvocation) => {
      check(invocation);
      const { file } = await locate(sessionId);
      const entries = [];
      for await (const entry of readTranscript(file, sessionId, signalFor(invocation))) entries.push(entry);
      check(invocation);
      return pageNativeAgentThreadMessages(sessionId, "windsurf-cascade-transcript", entries, { cursor, limit });
    },
    "threads.send": manualOnly,
    "endpoint.execute": manualOnly
  };
}
