import { getTimeoutMs } from "@rabiroute/host-api/shared/timeoutSettings";
import fs from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { discoverLocalDsh } from "./dshDiscovery.js";
import { connectDshOwner, movedDshOwner } from "./dshHttpAuth.js";
import { DshConnectionStore, dshLocalOrigin } from "./dshConnectionStore.js";
import { createDshSession, DEFAULT_DSH_SESSION_NAME, inspectDshBinding, isDshSessionId, type DshBindingInspection, type DshPrimaryBinding } from "./dshSessionBridge.js";

type DshRecoveryContext = {
  assertAuthorized?: () => void | Promise<void>;
  signal?: AbortSignal;
};

export type DshConfiguredBinding = {
  baseUrl?: string;
  sessionId: string;
  workspace: string;
  title?: string;
  replacementSessionId?: string;
  agentPreset?: string;
};

export type DshOwnerRecoveryPorts = {
  discover(): { homeDir: string; discoveredBaseUrls: string[] };
  movedOrigin?(baseUrl: string): string | undefined;
  reachable(baseUrl: string): Promise<boolean>;
  authorize(baseUrl: string, homeDir: string, context?: DshRecoveryContext): Promise<void>;
  verify(baseUrl: string, binding: DshPrimaryBinding): Promise<void>;
  launch(homeDir: string): Promise<void>;
  assertStartAllowed?(baseUrl: string): void;
  inspect?(baseUrl: string, sessionId: string, workspace: string, assertAuthorized?: DshRecoveryContext["assertAuthorized"], signal?: AbortSignal): Promise<DshBindingInspection>;
};
function workspaceKey(value: string) { return value.replace(/\\/g, "/").replace(/\/+$/, "").toLocaleLowerCase(); }
function localOrigin(value: string): string | undefined { try { return dshLocalOrigin(value); } catch { return undefined; } }

/** Readiness recovery only. Never replay a possibly accepted session.prompt. */
export class DshOwnerRecovery {
  private pending = new Map<string, Promise<string>>();
  private launches = new Map<string, Promise<void>>();
  private replacements = new Map<string, Promise<void>>();
  constructor(private readonly ports: DshOwnerRecoveryPorts = localDshRecoveryPorts()) {}

  async lookup(binding: DshConfiguredBinding, context: DshRecoveryContext = {}): Promise<DshBindingInspection> {
    const configured = binding.baseUrl?.trim();
    const original = configured && localOrigin(configured);
    const inspect = this.ports.inspect ?? inspectDshBinding;
    const assertCurrent = async () => {
      await context.assertAuthorized?.();
      context.signal?.throwIfAborted();
    };
    await assertCurrent();
    if (!isDshSessionId(binding.sessionId) || !binding.workspace?.trim()) throw new Error("The original DSH session ID and workspace are required.");
    if (original) this.ports.assertStartAllowed?.(original);
    if (configured && !original) {
      const result = await inspect(configured, binding.sessionId, binding.workspace, assertCurrent, context.signal);
      // A remote viewer's native catalog may hide a session it cannot access.
      if (result.status === "missing") throw new Error("The remote DSH connection could not prove that the original session is deleted.");
      return result;
    }

    let discovery = this.ports.discover();
    const find = async () => {
      const moved = original && this.ports.movedOrigin?.(original);
      const candidates = moved ? [moved] : [...new Set([original, ...discovery.discoveredBaseUrls.map(localOrigin)])];
      for (const candidate of candidates) {
        await assertCurrent();
        if (!candidate || !await this.ports.reachable(candidate)) continue;
        await assertCurrent();
        await this.ports.authorize(candidate, discovery.homeDir, { ...context, assertAuthorized: assertCurrent });
        const result = await inspect(candidate, binding.sessionId, binding.workspace, assertCurrent, context.signal);
        // A moved owner can prove ownership with the exact session and workspace.
        // Absence from a different listener does not prove deletion.
        if (candidate === original || result.status === "ready" || result.status === "archived") return result;
        if (moved) throw new Error("The current DSH owner could not verify the original session and workspace.");
      }
      return undefined;
    };
    const ready = await find();
    if (ready) return ready;
    await assertCurrent();
    if (original) this.ports.assertStartAllowed?.(original);
    await this.start(discovery.homeDir);
    await assertCurrent();
    discovery = this.ports.discover();
    const recovered = await find();
    if (!recovered) throw new Error("The original DSH owner could not verify the configured session after startup.");
    return recovered;
  }

  async recoverBinding(binding: DshConfiguredBinding, context: DshRecoveryContext = {}): Promise<DshBindingInspection> {
    const reserved = binding.replacementSessionId;
    if (!reserved || !isDshSessionId(reserved) || reserved === binding.sessionId) {
      throw new Error("A distinct reserved DSH replacement session ID is required.");
    }
    const original = await this.lookup(binding, context);
    if (original.status === "ready" || original.status === "workspace_mismatch") return original;
    const key = `${original.baseUrl}\n${reserved}`;
    const previous = this.replacements.get(key);
    const work = (previous ?? Promise.resolve()).then(async () => {
      // DSH may mint a different ID when asked to create an existing nonblank session.
      // Serialize initialization so a second caller sees the first caller's reserved row.
      if (previous) {
        const current = await this.lookup(binding, context);
        if (current.status === "ready" || current.status === "workspace_mismatch") return current;
        if (current.baseUrl !== original.baseUrl) throw new Error("The DSH owner changed during replacement initialization.");
      }
      const thread = await createDshSession({
        baseUrl: original.baseUrl,
        cwd: binding.workspace,
        title: binding.title?.trim() || DEFAULT_DSH_SESSION_NAME,
        agentPreset: binding.agentPreset,
        sessionId: reserved,
        resumeReserved: true,
        assertAuthorized: context.assertAuthorized,
        signal: context.signal
      });
      return { status: "ready" as const, baseUrl: original.baseUrl, sessionId: thread.id, workspace: thread.cwd };
    });
    const settled = work.then(() => {}, () => {});
    this.replacements.set(key, settled);
    try { return await work; }
    finally { if (this.replacements.get(key) === settled) this.replacements.delete(key); }
  }

  private start(homeDir: string): Promise<void> {
    const key = workspaceKey(homeDir);
    const current = this.launches.get(key);
    if (current) return current;
    // The managed launcher completes after it has verified the formal listening owner.
    const work = this.ports.launch(homeDir).finally(() => this.launches.delete(key));
    this.launches.set(key, work);
    return work;
  }

  ensure(binding: DshPrimaryBinding): Promise<string> {
    if (!localOrigin(binding.baseUrl)) return Promise.resolve(binding.baseUrl);
    const key = `${binding.baseUrl}\n${binding.sessionId}\n${workspaceKey(binding.cwd)}`;
    const old = this.pending.get(key); if (old) return old;
    const work = this.recover(binding).finally(() => this.pending.delete(key));
    this.pending.set(key, work); return work;
  }
  private async recover(binding: DshPrimaryBinding): Promise<string> {
    let discovery = this.ports.discover();
    this.ports.assertStartAllowed?.(binding.baseUrl);
    const find = async () => {
      const moved = this.ports.movedOrigin?.(binding.baseUrl);
      const candidates = moved ? [moved] : [...new Set([binding.baseUrl, ...discovery.discoveredBaseUrls].map(localOrigin).filter((v): v is string => !!v))];
      for (const baseUrl of candidates) {
        if (!await this.ports.reachable(baseUrl)) continue;
        // A reachable but different/unauthorized owner must not cause a new session.
        await this.ports.authorize(baseUrl, discovery.homeDir);
        await this.ports.verify(baseUrl, binding);
        return baseUrl;
      }
      return undefined;
    };
    let ready = await find(); if (ready) return ready;
    this.ports.assertStartAllowed?.(binding.baseUrl);
    await this.start(discovery.homeDir);
    discovery = this.ports.discover(); ready = await find();
    if (!ready) throw new Error("DSH 启动后仍未就绪，将自动重试");
    return ready;
  }
}

function localDshRecoveryPorts(): DshOwnerRecoveryPorts {
  const store = new DshConnectionStore();
  return {
    discover: () => discoverLocalDsh(),
    movedOrigin: movedDshOwner,
    reachable: async baseUrl => {
      try {
        const response = await fetch(baseUrl + "/", { redirect: "manual", signal: AbortSignal.timeout(getTimeoutMs("agent.dsh.recoveryProbe", 2000)) });
        await response.body?.cancel();
        return [200, 303, 401].includes(response.status);
      } catch { return false; }
    },
    assertStartAllowed: baseUrl => {
      if (store.resolve(baseUrl)?.state === "disconnected") throw new Error("DSH 连接已被手动断开，请在连接设置中恢复授权");
    },
    authorize: async (baseUrl, homeDir, context) => {
      const saved = store.resolve(baseUrl);
      if (saved?.state === "disconnected") throw new Error("DSH 连接已被手动断开，请在连接设置中恢复授权");
      if (saved?.state === "connected") return;
      // Only the registered local Home's bounded current launch log is consulted.
      const file = await fs.open(path.join(homeDir, "logs", "web-host.stdout.log"), "r");
      let tail: string;
      try {
        const stat = await file.stat(), size = Math.min(stat.size, 256 * 1024), buffer = Buffer.alloc(size);
        const read = await file.read(buffer, 0, size, stat.size - size); tail = buffer.subarray(0, read.bytesRead).toString("utf8");
      } finally { await file.close(); }
      let launchUrl = "";
      for (const match of tail.matchAll(/dsh web: (https?:\/\/[^\s<>"']+)/g)) {
        try { if (new URL(match[1]).origin === baseUrl) launchUrl = match[1]; } catch { /* unrelated banner */ }
      }
      if (!launchUrl) throw new Error("DSH 当前启动凭据不可用，将自动重试");
      const deadline = AbortSignal.timeout(getTimeoutMs("agent.dsh.recoveryConnect", 12000));
      const signal = context?.signal ? AbortSignal.any([context.signal, deadline]) : deadline;
      await connectDshOwner(launchUrl, store.readMetadata().revision, store, signal, context?.assertAuthorized);
    },
    verify: async (baseUrl, binding) => {
      const result = await inspectDshBinding(baseUrl, binding.sessionId, binding.cwd, undefined, AbortSignal.timeout(getTimeoutMs("agent.dsh.recoverySessions", 5000)));
      if (result.status !== "ready") {
        throw new Error("DSH 原会话或工作区不匹配，未创建替代会话");
      }
    },
    launch: async homeDir => {
      if (process.platform !== "win32") throw new Error("本机没有受支持的 DSH 自动启动入口");
      const launcher = path.join(homeDir, "start-dsh.ps1"); await fs.access(launcher);
      await new Promise<void>((resolve, reject) => {
        const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", launcher],
          { cwd: homeDir, windowsHide: true, stdio: "ignore" });
        const deadline = setTimeout(() => { child.kill(); reject(new Error("DSH 启动超时，将自动重试")); }, getTimeoutMs("deadline.dshOwnerRecovery.localDshRecoveryPorts", 90_000));
        child.once("error", error => { clearTimeout(deadline); reject(error); });
        child.once("exit", code => { clearTimeout(deadline); code === 0 ? resolve() : reject(new Error("DSH 启动入口失败，将自动重试")); });
      });
    }
  };
}
