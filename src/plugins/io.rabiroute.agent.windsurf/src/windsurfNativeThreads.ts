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

async function* readTranscript(file: string, signal?: AbortSignal): AsyncGenerator<NativeThreadMessageEntry> {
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
      if (step?.status !== "done") continue;
      if (step.type === "user_input" && typeof step.user_input?.user_response === "string" && step.user_input.user_response.trim()) {
        yield { sequence, record: { type: "message", role: "user", content: step.user_input.user_response } };
      } else if (step.type === "planner_response" && typeof step.planner_response?.response === "string" && step.planner_response.response.trim()) {
        yield { sequence, record: { type: "message", role: "assistant", content: step.planner_response.response } };
      }
    }
    if (streamError) throw streamError;
  } finally {
    lines.close();
    source.destroy();
  }
}

/** Cascade's documented JSONL exports belong to trajectory IDs, not to an IDE window or its cwd. */
export function createWindsurfNativeThreads(directory = windsurfTranscriptDirectory()) {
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
    const { file, updatedAt } = await locate(threadId);
    let title = threadId;
    for await (const { record } of readTranscript(file, invocation?.signal)) {
      if (record.role !== "user") continue;
      title = record.content.trim().replace(/\s+/g, " ").slice(0, 130);
      break;
    }
    return { id: threadId, title, updatedAt };
  }

  return {
    "threads.list": async (input: Parameters<typeof filterNativeAgentThreads>[1], invocation?: AgentAdapterInvocation) => {
      const files = await readdir(directory, { withFileTypes: true }).catch(error => {
        if (error.code === "ENOENT") return [];
        throw error;
      });
      const sessions = await Promise.all(files.flatMap(file => {
        const id = file.isFile() && transcriptName.exec(file.name)?.[1];
        if (!id) return [];
        return [read(id, invocation).catch(error => {
          if (error.code === "WINDSURF_TRANSCRIPT_NOT_FOUND" || error.code === "ENOENT") return undefined; // Native retention can remove a listed entry.
          throw error;
        })];
      }));
      return filterNativeAgentThreads(sessions.filter(session => session !== undefined), input);
    },
    "threads.read": ({ threadId }: { threadId: string }, invocation?: AgentAdapterInvocation) => read(threadId, invocation),
    "threads.history": async ({ sessionId, cursor, limit }: { sessionId: string; cursor?: string; limit?: number }, invocation?: AgentAdapterInvocation) => {
      const { file } = await locate(sessionId);
      const entries = [];
      for await (const entry of readTranscript(file, invocation?.signal)) entries.push(entry);
      return pageNativeAgentThreadMessages(sessionId, "windsurf-cascade-transcript", entries, { cursor, limit });
    },
    "threads.send": manualOnly,
    "endpoint.execute": manualOnly
  };
}
