import { setTimeout as delay } from "node:timers/promises";
import type { WebSocket } from "ws";
import type { CodexDesktopDelivery, CodexDesktopReasoningEffort, CodexThreadCreateParams,
  CodexThreadCreateResult, CodexTurnSandbox } from "@rabiroute/host-api/agentAdapters/codexContracts";
import { CodexDesktopPromptNotSentError, openCodexDesktopThread } from "./codexDesktopBridge.js";
import { connectRepairedCodexOwner } from "./windowsDesktopRepairOwnerConnection.js";
import { activeDesktopRepairDirectory } from "./windowsDesktopRepairState.js";
import { readCodexRolloutActivity } from "./codexRolloutActivity.js";

type Rpc = (method: string, params: unknown) => Promise<unknown>;
type RepairedDelivery = {
  threadId: string; prompt: string; cwd: string; sandbox: CodexTurnSandbox;
  model?: string; reasoningEffort?: CodexDesktopReasoningEffort; imagePaths?: string[];
  rolloutPath?: string;
  assertAuthorized?: () => void | Promise<void>;
};

const sandboxPolicy = { "read-only": "readOnly", "workspace-write": "workspaceWrite", "danger-full-access": "dangerFullAccess" } as const;

function rpcForSocket(socket: WebSocket): Rpc {
  let nextId = 0;
  return (method, params) => new Promise((resolve, reject) => {
    const id = ++nextId;
    const timer = setTimeout(() => finish(new Error(`Codex Desktop ${method} response timed out.`)), 15_000);
    function finish(error?: Error, data?: unknown) {
      clearTimeout(timer);
      socket.off("message", receive);
      socket.off("close", closed);
      socket.off("error", finish);
      if (error) reject(error);
      else resolve(data);
    }
    function closed() { finish(new Error("The verified Codex Desktop connection closed.")); }
    function receive(bytes: Buffer) {
      let reply: { id?: number; result?: unknown; error?: { code?: number } };
      try { reply = JSON.parse(bytes.toString("utf8")); }
      catch { finish(new Error("The verified Codex Desktop response was malformed.")); return; }
      if (reply.id !== id) return;
      if (reply.error) finish(new Error(`Codex Desktop ${method} rejected the request (${reply.error.code ?? "unknown"}).`));
      else finish(undefined, reply.result);
    }
    socket.on("message", receive);
    socket.once("close", closed);
    socket.once("error", finish);
    try { socket.send(JSON.stringify({ id, method, params })); }
    catch (error) { finish(error as Error); }
  });
}

async function connectActiveRepair() {
  if (process.platform !== "win32") return undefined;
  const directory = await activeDesktopRepairDirectory();
  return directory ? connectRepairedCodexOwner(directory).catch(() => undefined) : undefined;
}

export async function repairedCodexDesktopReady(): Promise<boolean> {
  const connection = await connectActiveRepair();
  if (!connection) return false;
  connection.socket.close();
  return true;
}

export async function deliverOnRepairedAppServer(rpc: Rpc, params: RepairedDelivery,
  dependencies = { openExactThread: openCodexDesktopThread, wait: () => delay(450), readActivity: readCodexRolloutActivity }): Promise<CodexDesktopDelivery> {
  let openedThread = false;
  let attempted = false;
  const { threadId } = params;
  try {
    await params.assertAuthorized?.();
    const loaded = async () => {
      const result = await rpc("thread/loaded/list", {}) as { data?: string[] } | undefined;
      return Array.isArray(result?.data) && result.data.includes(threadId);
    };
    let isLoaded = await loaded();
    if (!isLoaded) {
      await params.assertAuthorized?.();
      await dependencies.openExactThread(threadId);
      openedThread = true;
      for (let attempt = 0; attempt < 7; attempt++) {
        await dependencies.wait();
        isLoaded = await loaded();
        if (isLoaded) break;
      }
    }
    if (!isLoaded) throw new Error("Open the original Codex Desktop conversation before retrying direct delivery.");
    const { thread } = await rpc("thread/read", { threadId, includeTurns: false }) as {
      thread?: { id?: string; path?: string; status?: { type?: string } };
    };
    if (thread?.id !== threadId) throw new Error("Codex Desktop returned another conversation.");
    const status = thread.status?.type;
    const input = [{ type: "text", text: params.prompt, text_elements: [] },
      ...((params.imagePaths ?? []).map(path => ({ type: "localImage", path })))];
    if (status === "active") {
      // Several shipped Desktop App Servers expose live status but do not
      // support listing rollout turns. Use the original rollout's turn ID;
      // turn/steer still atomically rejects a changed expectedTurnId.
      const activity = await dependencies.readActivity(params.rolloutPath || thread.path || "", { threadId, includeTurnId: true });
      if (activity.state !== "active" || !activity.turnId) throw new Error("Could not verify the active Codex Desktop turn.");
      await params.assertAuthorized?.();
      attempted = true;
      const receipt = await rpc("turn/steer", { threadId, expectedTurnId: activity.turnId, input }) as { turnId?: string } | undefined;
      if (receipt?.turnId !== activity.turnId) throw new Error("Codex Desktop steering returned a different turn receipt.");
      return { threadId, openedThread, action: "steered", transport: "desktop-ipc" };
    }
    if (status !== "idle") throw new Error("Could not verify the current Codex Desktop turn; direct delivery was not sent.");
    await params.assertAuthorized?.();
    attempted = true;
    const receipt = await rpc("turn/start", { threadId, input, cwd: params.cwd,
      sandboxPolicy: { type: sandboxPolicy[params.sandbox] },
      ...(params.model !== undefined ? { model: params.model } : {}), ...(params.reasoningEffort !== undefined ? { effort: params.reasoningEffort } : {}) }) as { turn?: { id?: string } } | undefined;
    if (!receipt?.turn?.id) throw new Error("Codex Desktop did not return an original turn receipt.");
    return { threadId, openedThread, action: "started", transport: "desktop-ipc" };
  } catch (error) {
    if (attempted) throw error;
    throw new CodexDesktopPromptNotSentError(error);
  }
}

async function withRepairedAppServer<T>(operation: (rpc: Rpc) => Promise<T>): Promise<T | undefined> {
  const connection = await connectActiveRepair();
  if (!connection) return undefined;
  const { socket } = connection;
  socket.on("error", () => {});
  try {
    const rpc = rpcForSocket(socket);
    try {
      await rpc("initialize", { clientInfo: { name: "rabiroute_desktop_repair", title: "RabiRoute", version: "1.0.0" } });
      socket.send(JSON.stringify({ method: "initialized" }));
    } catch (error) { throw new CodexDesktopPromptNotSentError(error); }
    return await operation(rpc);
  } finally { socket.close(); }
}

export function tryDeliverThroughCodexDesktopRepair(params: RepairedDelivery): Promise<CodexDesktopDelivery | undefined> {
  return withRepairedAppServer(rpc => deliverOnRepairedAppServer(rpc, params));
}

export async function createOnRepairedAppServer(rpc: Rpc, params: CodexThreadCreateParams): Promise<CodexThreadCreateResult> {
  const result = await rpc("thread/start", {
    cwd: params.cwd,
    sandbox: params.sandbox,
    ephemeral: false,
    serviceName: "rabiroute-desktop",
    developerInstructions: params.developerInstructions
  }) as { thread?: { id?: string } } | undefined;
  const threadId = result?.thread?.id;
  if (!threadId) throw new Error("Codex Desktop did not return a new task ID.");
  params.onCreationStage?.("thread_created", threadId);
  params.onCreationStage?.("naming", threadId);
  await rpc("thread/name/set", { threadId, name: params.title });
  const created: CodexThreadCreateResult = {
    id: threadId,
    title: params.title,
    cwd: params.cwd,
    updatedAt: new Date().toISOString(),
    source: "Codex Desktop",
    initialTurnStatus: "not-requested"
  };
  if (!params.prompt.trim()) return created;
  params.onCreationStage?.("initial_turn", threadId);
  try {
    await deliverOnRepairedAppServer(rpc, { ...params, threadId });
    created.initialTurnStatus = "started";
  } catch (error) {
    created.initialTurnStatus = "failed";
    created.initialTurnError = error instanceof Error ? error.message : String(error);
  }
  return created;
}

export function tryCreateThroughCodexDesktopRepair(params: CodexThreadCreateParams): Promise<CodexThreadCreateResult | undefined> {
  return withRepairedAppServer(rpc => createOnRepairedAppServer(rpc, params));
}
