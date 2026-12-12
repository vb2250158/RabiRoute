import path from "node:path";
import { isCodexTaskId, sameCodexWorkspace } from "@rabiroute/host-api/codexTaskIdentity";
import { normalizeCodexThreadTitle } from "@rabiroute/host-api/shared/codexThreadTitle";
import type { CodexThreadCreateParams, CodexThreadCreateResult } from "@rabiroute/host-api/agentAdapters/codexContracts";
import type { CodexDesktopThread } from "../codexDesktopBridge.js";

type ConfiguredBinding = {
  sessionId: string;
  workspace: string;
  title?: string;
  developerInstructions?: string;
};

type BindingResult = {
  status: "ready" | "archived" | "missing";
  sessionId: string;
  workspace: string;
};

type CreateStage = NonNullable<CodexThreadCreateParams["onCreationStage"]>;
type CreatedThread = CodexThreadCreateResult;
type BindingThread = Pick<CodexDesktopThread, "id" | "cwd" | "archived" | "updatedAt">;

/** The Manager provides its existing durable thread-creation reservation. */
export type ReserveConfiguredCodexSession = (callbacks: {
  create: (onStage: CreateStage) => Promise<CreatedThread>;
  recoverCreated: (receipt: Readonly<{ threadId?: string }>) => Promise<CreatedThread | undefined>;
}) => Promise<CreatedThread>;

type NativePorts = {
  readExact: (sessionId: string) => BindingThread | null;
  awaitCreated: (sessionId: string, signal?: AbortSignal) => Promise<BindingThread>;
  ensureDesktop: (signal?: AbortSignal, assertCurrent?: () => void) => Promise<void>;
  create: (params: CodexThreadCreateParams & { assertCurrent?: () => void }) => Promise<CreatedThread>;
  rename: (params: { threadId: string; title: string; cwd: string }) => Promise<{ title: string }>;
};

type Invocation = { assertCurrent?: () => void; signal?: AbortSignal };

/** Share a cold start across configured tasks. A stopped caller cannot trigger another launch. */
export function createCodexConfiguredDesktopStartup(
  ports: { ready: () => Promise<boolean>; activate: (assertCurrent?: () => void) => Promise<void> }
) {
  let starting: Promise<void> | undefined;
  return async (signal?: AbortSignal, assertCurrent?: () => void): Promise<void> => {
    signal?.throwIfAborted();
    assertCurrent?.();
    if (await ports.ready()) return;
    signal?.throwIfAborted();
    assertCurrent?.();
    starting ??= (async () => {
      try { await ports.activate(assertCurrent); }
      catch (error) {
        if (await ports.ready()) return;
        throw error;
      }
      if (!await ports.ready()) throw new Error("Codex Desktop was started but its native owner has not connected.");
    })().finally(() => { starting = undefined; });
    await starting;
    signal?.throwIfAborted();
    assertCurrent?.();
  };
}

/** Only invoked for authorized delivery to an already configured Desktop binding. */
export function createCodexConfiguredBindingOperations(ports: NativePorts) {
  async function lookup(binding: ConfiguredBinding, invocation?: Invocation): Promise<BindingResult> {
    if (!isCodexTaskId(binding.sessionId) || !path.isAbsolute(binding.workspace)) {
      throw new Error("Codex Desktop binding requires an exact task ID and an absolute workspace.");
    }
    invocation?.signal?.throwIfAborted();
    invocation?.assertCurrent?.();
    await ports.ensureDesktop(invocation?.signal, invocation?.assertCurrent);
    invocation?.signal?.throwIfAborted();
    invocation?.assertCurrent?.();
    const exact = ports.readExact(binding.sessionId);
    if (exact && exact.id !== binding.sessionId) throw new Error("Codex Desktop returned a different task from the configured ID.");
    // A Desktop task's mutable default cwd doesn't change its exact identity.
    // Return the authorised workspace that the next turn will use.
    return {
      status: !exact ? "missing" : exact.archived ? "archived" : "ready",
      sessionId: binding.sessionId, workspace: binding.workspace
    };
  }

  async function recover(binding: ConfiguredBinding, reserve: ReserveConfiguredCodexSession, invocation?: Invocation): Promise<BindingResult> {
    const original = await lookup(binding, invocation);
    if (original.status === "ready") return original;
    const title = normalizeCodexThreadTitle(binding.title ?? "");
    const assertCurrent = () => {
      invocation?.signal?.throwIfAborted();
      invocation?.assertCurrent?.();
    };
    assertCurrent();
    const created = await reserve({
      create: onCreationStage => {
        assertCurrent();
        return ports.create({
          title, cwd: binding.workspace, prompt: "", sandbox: "workspace-write",
          developerInstructions: binding.developerInstructions ?? "这是由 RabiRoute 创建并交给 Codex Desktop 执行的任务。实际消息仅通过 Desktop IPC 投递。",
          onCreationStage, assertCurrent
        });
      },
      async recoverCreated(receipt) {
        if (!receipt.threadId || !isCodexTaskId(receipt.threadId) || receipt.threadId === binding.sessionId) return;
        assertCurrent();
        const exact = ports.readExact(receipt.threadId);
        if (!exact || exact.archived || !sameCodexWorkspace(exact.cwd, binding.workspace)) return;
        const renamed = await ports.rename({ threadId: exact.id, title, cwd: binding.workspace });
        return { id: exact.id, title: renamed.title, cwd: exact.cwd, updatedAt: exact.updatedAt,
          source: "Codex Desktop task bootstrap", initialTurnStatus: "not-requested" };
      }
    });
    assertCurrent();
    if (created.id === binding.sessionId || !isCodexTaskId(created.id)) {
      throw new Error("Codex Desktop did not return a separate task ID for the replacement.");
    }
    // The reservation holds the acknowledged ID even while its Desktop index is catching up.
    // Returning an error at this stage cannot create a second task on retry.
    const exact = await ports.awaitCreated(created.id, invocation?.signal);
    assertCurrent();
    if (exact.id !== created.id || exact.archived || !sameCodexWorkspace(exact.cwd, binding.workspace)) {
      throw new Error("The reserved Codex Desktop replacement is not available in the configured workspace.");
    }
    return { status: "ready", sessionId: exact.id, workspace: binding.workspace };
  }

  return { lookup, recover };
}
