import { EventEmitter, once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { WebSocket } from "ws";
import type { CodexDesktopDelivery, CodexDesktopReasoningEffort, CodexThreadCreateParams,
  CodexThreadCreateResult, CodexTurnSandbox } from "@rabiroute/host-api/agentAdapters/codexContracts";
import { getTimeoutMs } from "@rabiroute/host-api/shared/timeoutSettings";
import { CodexDesktopPromptNotSentError, desktopDeliveryPending, trackDesktopDelivery } from "./codexDesktopBridge.js";
import { connectRepairedCodexOwner } from "./windowsDesktopRepairOwnerConnection.js";
import { activeDesktopRepairDirectory } from "./windowsDesktopRepairState.js";
import { readCodexRolloutActivity } from "./codexRolloutActivity.js";

type Rpc = (method: string, params: unknown) => Promise<unknown>;
type RepairedDelivery = {
  threadId: string; prompt: string; cwd: string; sandbox: CodexTurnSandbox;
  model?: string; reasoningEffort?: CodexDesktopReasoningEffort; imagePaths?: string[];
  rolloutPath?: string;
  deliveryMode?: "queue";
  assertAuthorized?: () => void | Promise<void>;
};
type RepairedDeliveryDependencies = {
  readActivity: typeof readCodexRolloutActivity;
  waitForTurnChange?: (threadId: string, signal: AbortSignal) => Promise<void>;
};

const sandboxPolicy = { "read-only": "readOnly", "workspace-write": "workspaceWrite", "danger-full-access": "dangerFullAccess" } as const;

function rememberActiveTurn(turns: Map<string, string>, threadId: string, turnId: string): void {
  turns.delete(threadId);
  turns.set(threadId, turnId);
  if (turns.size > 128) turns.delete(turns.keys().next().value!);
}

function rpcForSocket(socket: WebSocket, turns: Map<string, string>, turnChanges: EventEmitter): Rpc {
  let nextId = 0;
  const pending = new Map<number, (error?: Error, data?: unknown) => void>();
  const fail = (error: Error) => {
    for (const finish of pending.values()) finish(error);
  };
  socket.on("error", fail);
  socket.once("close", () => fail(new Error("The verified Codex Desktop connection closed.")));
  socket.on("message", (bytes: Buffer) => {
    let reply: { id?: number; result?: unknown; error?: { code?: number }; method?: string;
      params?: { threadId?: string; turn?: { id?: string } } };
    try { reply = JSON.parse(bytes.toString("utf8")); }
    catch { socket.terminate(); return; }
    if (typeof reply?.id !== "number") {
      const threadId = reply?.params?.threadId, turnId = reply?.params?.turn?.id;
      if (typeof threadId === "string" && typeof turnId === "string") {
        if (reply.method === "turn/started") rememberActiveTurn(turns, threadId, turnId);
        if (reply.method === "turn/completed") {
          if (turns.get(threadId) === turnId) turns.delete(threadId);
          turnChanges.emit(`turn:${threadId}`);
        }
      }
      return;
    }
    const finish = pending.get(reply.id);
    if (reply.error) finish?.(new Error(`Codex Desktop rejected the request (${reply.error.code ?? "unknown"}).`));
    else finish?.(undefined, reply.result);
  });
  return (method, params) => new Promise((resolve, reject) => {
    const id = ++nextId;
    const timer = setTimeout(() => finish(new Error(`Codex Desktop ${method} response timed out.`)), 15_000);
    function finish(error?: Error, data?: unknown) {
      clearTimeout(timer);
      pending.delete(id);
      if (error) reject(error);
      else resolve(data);
    }
    pending.set(id, finish);
    try {
      if (socket.readyState !== WebSocket.OPEN) throw new Error("The verified Codex Desktop connection is unavailable.");
      socket.send(JSON.stringify({ id, method, params }), error => { if (error) finish(error); });
    }
    catch (error) { finish(error as Error); }
  });
}

export async function deliverOnRepairedAppServer(rpc: Rpc, params: RepairedDelivery,
  dependencies: RepairedDeliveryDependencies = { readActivity: readCodexRolloutActivity },
  activeTurns?: Map<string, string>): Promise<CodexDesktopDelivery> {
  let openedThread = false;
  let attempted = false;
  const { threadId } = params;
  try {
    await params.assertAuthorized?.();
    const readExactThread = async () => {
      const result = await rpc("thread/read", { threadId, includeTurns: false }) as {
        thread?: { id?: string; path?: string; status?: { type?: string } };
      } | undefined;
      if (result?.thread?.id !== threadId) throw new Error("Codex Desktop returned another conversation or no thread.");
      return result.thread;
    };
    let thread = await readExactThread();
    if (thread.status?.type === "notLoaded") {
      await params.assertAuthorized?.();
      // Resume on the verified Desktop owner by ID only. Path, history and
      // configuration overrides can change the thread selected or its settings.
      const resumed = await rpc("thread/resume", { threadId, excludeTurns: true }) as { thread?: { id?: string } } | undefined;
      if (resumed?.thread?.id !== threadId) throw new Error("Codex Desktop resumed another conversation or returned no thread.");
      openedThread = true;
      await params.assertAuthorized?.();
      thread = await readExactThread();
    }
    if (params.deliveryMode === "queue" && thread.status?.type === "active") {
      const budget = AbortSignal.timeout(getTimeoutMs("codex.desktop.queuedTurn", 600_000));
      while (thread.status?.type === "active") {
        if (dependencies.waitForTurnChange) await dependencies.waitForTurnChange(threadId, budget);
        else await delay(2_000, undefined, { signal: budget });
        budget.throwIfAborted();
        await params.assertAuthorized?.();
        thread = await readExactThread();
      }
    }
    const status = thread.status?.type;
    const input = [{ type: "text", text: params.prompt, text_elements: [] },
      ...((params.imagePaths ?? []).map(path => ({ type: "localImage", path })))];
    if (status === "active") {
      // Several shipped Desktop App Servers expose live status but do not
      // support listing rollout turns. Use the original rollout's turn ID;
      // turn/steer still atomically rejects a changed expectedTurnId.
      let turnId = activeTurns?.get(threadId);
      if (!turnId) {
        const activity = await dependencies.readActivity(params.rolloutPath || thread.path || "", { threadId, includeTurnId: true });
        turnId = activity.state === "active" ? activity.turnId : activeTurns?.get(threadId);
      }
      if (!turnId) {
        // After relaunch, a restored task can already have a live turn before
        // this connection sees its first lifecycle event or rollout entry.
        const latest = await rpc("thread/turns/list", { threadId, limit: 1, sortDirection: "desc" })
          .catch(() => undefined) as { data?: Array<{ id?: string; status?: string }> } | undefined;
        const newest = latest?.data?.[0];
        if (newest?.status === "inProgress" && typeof newest.id === "string") turnId = newest.id;
      }
      if (!turnId) throw new Error("Could not verify the active Codex Desktop turn.");
      await params.assertAuthorized?.();
      attempted = true;
      const receipt = await rpc("turn/steer", { threadId, expectedTurnId: turnId, input }) as { turnId?: string } | undefined;
      if (receipt?.turnId !== turnId) throw new Error("Codex Desktop steering returned a different turn receipt.");
      return { threadId, openedThread, action: "steered", transport: "desktop-ipc" };
    }
    if (status !== "idle") throw new Error("Could not verify the current Codex Desktop turn; direct delivery was not sent.");
    activeTurns?.delete(threadId);
    await params.assertAuthorized?.();
    attempted = true;
    const receipt = await rpc("turn/start", { threadId, input, cwd: params.cwd,
      sandboxPolicy: { type: sandboxPolicy[params.sandbox] },
      ...(params.model !== undefined ? { model: params.model } : {}), ...(params.reasoningEffort !== undefined ? { effort: params.reasoningEffort } : {}) }) as { turn?: { id?: string } } | undefined;
    if (!receipt?.turn?.id) throw new Error("Codex Desktop did not return an original turn receipt.");
    if (activeTurns) rememberActiveTurn(activeTurns, threadId, receipt.turn.id);
    return { threadId, openedThread, action: "started", transport: "desktop-ipc" };
  } catch (error) {
    if (attempted) throw error;
    throw new CodexDesktopPromptNotSentError(error);
  }
}

export async function createOnRepairedAppServer(rpc: Rpc, params: CodexThreadCreateParams, activeTurns?: Map<string, string>): Promise<CodexThreadCreateResult> {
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
    await deliverOnRepairedAppServer(rpc, { ...params, threadId }, undefined, activeTurns);
    created.initialTurnStatus = "started";
  } catch (error) {
    created.initialTurnStatus = "failed";
    created.initialTurnError = error instanceof Error ? error.message : String(error);
  }
  return created;
}

export function createRepairedCodexDesktop({
  readDirectory = () => process.platform === "win32" ? activeDesktopRepairDirectory() : Promise.resolve(undefined),
  connect = connectRepairedCodexOwner,
  onSlowOperation = (_timing: { operation: string; elapsedMs: number; phases: Record<string, number> }) => {}
} = {}) {
  type LiveConnection = NonNullable<Awaited<ReturnType<typeof connect>>> & {
    directory: string; rpc: Rpc; activeTurns: Map<string, string>;
    waitForTurnChange: NonNullable<RepairedDeliveryDependencies["waitForTurnChange"]>;
  };
  let live: LiveConnection | undefined;
  let connecting: Promise<LiveConnection | undefined> | undefined;
  let disposed = false;
  const deliveries = new Map<string, Promise<CodexDesktopDelivery | undefined>>();

  async function getLive(): Promise<LiveConnection | undefined> {
    const directory = await readDirectory();
    if (disposed) return undefined;
    const previous = live;
    if (previous) {
      const current = previous.directory === directory && previous.socket.readyState === WebSocket.OPEN
        && await previous.isCurrent().catch(() => false);
      if (disposed) return undefined;
      if (current && live === previous && previous.socket.readyState === WebSocket.OPEN) return previous;
      if (live === previous) {
        live = undefined;
        previous.socket.terminate();
      }
      if (live) return getLive();
    }
    if (!directory) return undefined;
    connecting ??= (async () => {
      const connection = await connect(directory).catch(() => undefined);
      if (!connection) return undefined;
      const { socket } = connection;
      const activeTurns = new Map<string, string>();
      const turnChanges = new EventEmitter();
      const lifetime = new AbortController();
      socket.once("close", () => lifetime.abort(new Error("The verified Codex Desktop connection closed.")));
      const rpc = rpcForSocket(socket, activeTurns, turnChanges);
      const waitForTurnChange: LiveConnection["waitForTurnChange"] = async (threadId, budget) => {
        // A restored turn may finish before its notification reaches this connection.
        const refresh = AbortSignal.timeout(2_000);
        const current = AbortSignal.any([lifetime.signal, budget]);
        try { await once(turnChanges, `turn:${threadId}`, { signal: AbortSignal.any([current, refresh]) }); }
        catch (error) { if (current.aborted || !refresh.aborted) throw error; }
        current.throwIfAborted();
      };
      let initialized = false;
      try {
        if (directory !== await readDirectory() || disposed) return undefined;
        await rpc("initialize", { clientInfo: { name: "rabiroute_desktop_repair", title: "RabiRoute", version: "1.0.0" } });
        if (disposed || socket.readyState !== WebSocket.OPEN) return undefined;
        socket.send(JSON.stringify({ method: "initialized" }));
        initialized = true;
        return live = { ...connection, directory, rpc, activeTurns, waitForTurnChange };
      } catch (error) {
        throw new CodexDesktopPromptNotSentError(error);
      } finally {
        if (!initialized) socket.terminate();
      }
    })().finally(() => { connecting = undefined; });
    const result = await connecting;
    return result?.directory === directory ? result : undefined;
  }

  async function run<T>(operation: string, execute: (rpc: Rpc, connection: LiveConnection) => Promise<T>): Promise<T | undefined> {
    const started = performance.now();
    const connection = await getLive();
    if (!connection) return undefined;
    const phases = { connection: Math.round(performance.now() - started) } as Record<string, number>;
    const timedRpc: Rpc = async (method, params) => {
      const rpcStarted = performance.now();
      try { return await connection.rpc(method, params); }
      finally { phases[method] = (phases[method] ?? 0) + Math.round(performance.now() - rpcStarted); }
    };
    try { return await execute(timedRpc, connection); }
    finally {
      const elapsedMs = Math.round(performance.now() - started);
      if (elapsedMs >= 250) {
        try { onSlowOperation({ operation, elapsedMs, phases }); }
        catch { /* Diagnostics do not change native delivery outcomes. */ }
      }
    }
  }

  return {
    async ready() { return Boolean(await getLive().catch(() => undefined)); },
    // A probe can identify a matching, unloaded orphan without mutating it.
    // Only an authorized start may load that ID and must prove idle afterwards.
    async idleAfterSwitch(threadId: string, turnId: string, start?: {
      prompt: string; deliveryId: string; canStillResume: (options?: { loadedOriginal: true }) => Promise<boolean>; allowed: () => boolean;
    }): Promise<boolean> {
      return await run("switch-idle", async (rpc, connection) => {
        const free = () => !connection.activeTurns.has(threadId) && !desktopDeliveryPending(threadId)
          && live === connection && !disposed;
        const read = async () => {
          const result = await rpc("thread/read", { threadId, includeTurns: false }) as {
            thread?: { id?: string; status?: { type?: string; activeFlags?: unknown[] }; requests?: unknown[] };
          };
          const thread = result?.thread;
          const status = thread?.status;
          if (thread?.id !== threadId || !(status?.type === "idle" || status?.type === "notLoaded")
            || (status.activeFlags ?? []).length !== 0 || (thread.requests ?? []).length !== 0 || !free()) return;
          return status.type;
        };
        const unchanged = async () => {
          const latest = await rpc("thread/turns/list", {
            threadId, limit: 1, sortDirection: "desc", itemsView: "notLoaded"
          }) as { data?: { id?: string; status?: string }[] };
          const last = latest?.data?.[0];
          return last?.id === turnId && (last.status === "failed" || last.status === "interrupted");
        };
        const status = await read();
        if (!status || !await unchanged() || !free()) return false;
        if (!start) return true;
        const authorized = async (expected: "idle" | "notLoaded") => start.allowed() && await connection.isCurrent()
          && await start.canStillResume(status === "notLoaded" && expected === "idle" ? { loadedOriginal: true } : undefined)
          && await unchanged() && await read() === expected && free() && start.allowed();
        if (status === "notLoaded") {
          if (!await authorized("notLoaded") || !free() || !start.allowed()) return false;
          const result = await rpc("thread/resume", { threadId, excludeTurns: true }) as { thread?: { id?: string } };
          if (result?.thread?.id !== threadId) return false;
        }
        if (!await authorized("idle") || !free() || !start.allowed()) return false;
        // Leave sandbox, approvals, cwd, model and effort with this Desktop thread.
        const receipt = await rpc("turn/start", {
          threadId, clientUserMessageId: start.deliveryId, input: [{ type: "text", text: start.prompt, text_elements: [] }]
        }) as { turn?: { id?: string } };
        const id = receipt?.turn?.id;
        return typeof id === "string" && id.length > 0 && id !== turnId;
      }) === true;
    },
    async readThreadActivity(threadId: string): Promise<"active" | "idle" | undefined> {
      return run("read-activity", async rpc => {
        const response = await rpc("thread/read", { threadId, includeTurns: false }) as {
          thread?: { id?: string; status?: { type?: string } }
        } | undefined;
        if (response?.thread?.id !== threadId) return undefined;
        const status = response.thread.status?.type;
        if (status === "active") return "active";
        if (status === "idle" || status === "notLoaded") return "idle";
        return undefined;
      }).catch(() => undefined);
    },
    deliver(params: RepairedDelivery) {
      const { threadId } = params;
      const previous = deliveries.get(threadId);
      const pending = (previous?.catch(() => undefined) ?? Promise.resolve()).then(() =>
        run("deliver", (rpc, connection) => deliverOnRepairedAppServer(rpc, params, {
          readActivity: readCodexRolloutActivity, waitForTurnChange: connection.waitForTurnChange
        }, connection.activeTurns)));
      deliveries.set(threadId, pending);
      const release = trackDesktopDelivery(threadId);
      return pending.finally(() => {
        release();
        if (deliveries.get(threadId) === pending) deliveries.delete(threadId);
      });
    },
    create(params: CodexThreadCreateParams) {
      return run("create", (rpc, connection) => createOnRepairedAppServer(rpc, params, connection.activeTurns));
    },
    dispose() {
      disposed = true;
      live?.socket.terminate();
      live = undefined;
    }
  };
}
