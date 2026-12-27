import { createHash, randomUUID } from "node:crypto";
import { CodexDesktopBridge, codexDesktopDeliveryReceiptConfirmed, desktopDeliveryPending, type CodexDesktopBridgeOptions } from "./codexDesktopBridge.js";
import type { createCodexRuntime } from "./codexRuntime.js";
import { createRepairedCodexDesktop } from "./windowsDesktopRepairedDelivery.js";

type Runtime = Pick<ReturnType<typeof createCodexRuntime>, "readCodexThread" | "ensureCodexDesktopDeliveryMarkerForTest">;
type ResumeCheck = (options?: { loadedOriginal: true }) => Promise<boolean>;
type Broadcast = Parameters<NonNullable<CodexDesktopBridgeOptions["onBroadcast"]>>[0];
type Dependencies = {
  bridge: (options: CodexDesktopBridgeOptions) => Pick<CodexDesktopBridge, "threadOwner" | "watchProgress" | "startIdleOwner" | "close">;
  repaired: () => Pick<ReturnType<typeof createRepairedCodexDesktop>, "idleAfterSwitch" | "dispose">;
  receipt: typeof codexDesktopDeliveryReceiptConfirmed;
};
const defaults: Dependencies = {
  bridge: options => new CodexDesktopBridge(options),
  repaired: createRepairedCodexDesktop,
  receipt: codexDesktopDeliveryReceiptConfirmed
};

function marker(threadId: string, turnId: string) {
  const bytes = createHash("sha256").update(JSON.stringify(["desktop-switch", threadId, turnId])).digest();
  bytes[6] = 0x80 | (bytes[6] & 0x0f);
  bytes[8] = 0x80 | (bytes[8] & 0x3f);
  const hex = bytes.toString("hex");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20, 32)].join("-");
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function empty(value: unknown) {
  return Array.isArray(value) && value.length === 0;
}

// Only a new complete snapshot from the discovered owner is positive evidence.
// Do not use an inactive rollout, an empty active list or a missing response as proof.
function idleSnapshot(change: unknown, threadId: string, turnId: string) {
  const snapshot = record(change);
  const state = record(snapshot?.conversationState);
  if (snapshot?.type !== "snapshot" || !Number.isSafeInteger(snapshot.revision) || state?.id !== threadId) return false;
  const status = record(state.threadRuntimeStatus);
  if (status?.type !== "idle" || !empty(state.requests) || !empty(status.activeFlags ?? [])
    || !empty(state.pendingRequests ?? []) || !empty(state.queuedMessages ?? [])
    || !empty(state.queuedPreviews ?? []) || state.pendingRequest || state.activeTurnId) return false;
  const history = record(record(state.turnHistory)?.history);
  const entities = record(history?.entitiesByKey);
  if (!entities) return false;
  const islands = history?.islands;
  const entries = Array.isArray(islands) ? record(islands.at(-1))?.entries : undefined;
  const key = Array.isArray(entries) ? record(entries.at(-1))?.value : undefined;
  const turns = Object.values(entities).map(record);
  const last = typeof key === "string" ? record(entities[key]) : turns.length === 1 ? turns[0] : undefined;
  if (last?.turnId !== turnId || (state.lastTurnId != null && state.lastTurnId !== turnId)
    || !(last.status === "failed" || last.status === "interrupted")) return false;
  return turns.every(turn => turn?.status === "completed" || turn?.status === "failed" || turn?.status === "interrupted");
}

export function createDesktopSwitchContinue(runtime: Runtime, signal: AbortSignal, readOnly: () => boolean,
  dependencies: Dependencies = defaults) {
  const attempted = new Set<string>();

  async function check(threadId: string, turnId: string, resume?: ResumeCheck): Promise<boolean> {
    if (!threadId || !turnId || signal.aborted || readOnly()) return false;
    const budget = AbortSignal.any([signal, AbortSignal.timeout(resume ? 25_000 : 6_000)]);
    let owner: string | undefined;
    let fresh = false;
    let active = true;
    const allowed = () => active && !budget.aborted && !readOnly() && !desktopDeliveryPending(threadId);
    let resolveSnapshot!: (idle: boolean) => void;
    const snapshot = new Promise<boolean>(resolve => { resolveSnapshot = resolve; });
    const bridge = dependencies.bridge({
      lateStartReconcileMs: 0,
      onThreadActivity(id) { if (id === null) fresh = false; },
      onBroadcast(message: Broadcast) {
        if (!owner || message.method !== "thread-stream-state-changed" || message.sourceClientId !== owner) return;
        const params = record(message.params);
        if (params?.hostId !== "local" || params.conversationId !== threadId) return;
        fresh = message.version === 13 && idleSnapshot(params.change, threadId, turnId);
        resolveSnapshot(fresh);
      }
    });
    const repaired = dependencies.repaired();
    const run = async () => {
      const id = marker(threadId, turnId);
      const thread = record(await runtime.readCodexThread(threadId, { ownerOnly: true }));
      if (!allowed() || thread?.id !== threadId || thread.archived || typeof thread.cwd !== "string" || !thread.cwd
        || typeof thread.rolloutPath !== "string" || !thread.rolloutPath) return false;
      if (resume && await dependencies.receipt(threadId, id, budget)) return false;
      if (!allowed()) return false;
      owner = await bridge.threadOwner(threadId).catch(() => undefined);
      if (!allowed()) return false;
      const prompt = resume ? runtime.ensureCodexDesktopDeliveryMarkerForTest(
        "继续刚才中断的任务。先核对已完成步骤和在途操作，避免重复执行，保留原有审批要求。", id
      ).prompt : "";
      const authorize: ResumeCheck = async options => {
        if (!resume || !allowed()) return false;
        const current = record(await runtime.readCodexThread(threadId, { ownerOnly: true }));
        return current?.id === threadId && !current.archived && current.cwd === thread.cwd
          && current.rolloutPath === thread.rolloutPath && allowed() && await resume(options) && allowed();
      };
      if (!owner) return repaired.idleAfterSwitch(threadId, turnId,
        resume ? { prompt, deliveryId: id, allowed, canStillResume: authorize } : undefined);
      // A sentinel keeps this isolated subscription alive after the previous turn
      // ended, so an intervening change can veto dispatch during authorization.
      await bridge.watchProgress(threadId, randomUUID(), () => {});
      if (!await snapshot || !fresh || !allowed()) return false;
      if (!resume) return true;
      return bridge.startIdleOwner(owner, {
        threadId, cwd: thread.cwd, prompt,
        async assertAuthorized() {
          if (!fresh || !await authorize() || !fresh || !allowed()) throw new Error("Codex Desktop recovery no longer authorized.");
        }
      });
    };
    let cancel!: () => void;
    const cancelled = new Promise<false>(resolve => { cancel = () => resolve(false); });
    budget.addEventListener("abort", cancel, { once: true });
    try { return await Promise.race([run(), cancelled]); }
    finally {
      active = false;
      budget.removeEventListener("abort", cancel);
      bridge.close();
      repaired.dispose();
    }
  }

  return {
    isIdle: (threadId: string, turnId: string) => check(threadId, turnId).catch(() => false),
    async continueOnce(threadId: string, turnId: string, canStillResume: ResumeCheck) {
      const id = marker(threadId, turnId);
      if (attempted.has(id)) return false;
      attempted.add(id);
      return check(threadId, turnId, canStillResume).catch(() => false);
    }
  };
}
