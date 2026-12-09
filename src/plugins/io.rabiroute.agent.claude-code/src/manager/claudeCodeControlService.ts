/**
 * Manager-owned installation helper for the Claude Code CLI.
 *
 * The only mutating action this package offers is an explicit global npm installation, started by
 * the user from the Agent card. Login stays interactive in the user's own terminal, so this
 * service returns guidance instead of driving a browser/TUI flow it cannot complete.
 */

import { execFile, type ChildProcess, type ExecFileException } from "node:child_process";
import { getTimeoutMs } from "@rabiroute/host-api/shared/timeoutSettings";
import { resolveNpmCli } from "@rabiroute/host-api/shared/npmCli";
import { stopChildProcessTree } from "@rabiroute/host-api/runtime/windowsProcessTree";
import { claudeCodeLoginGuidance } from "../agentAdapters/claudeCodeManagerApi.js";

export type ClaudeCodeInstallResult = Readonly<{ stdout?: string; stderr?: string }>;
export type ClaudeCodeInstallFailure = Readonly<{ error: string; stderr?: string }>;
export type ClaudeCodeLoginGuidance = ReturnType<typeof claudeCodeLoginGuidance>;

type InstallCallback = (error: ExecFileException | null, stdout: string, stderr: string) => void;

export type ClaudeCodeControlDependencies = Readonly<{
  execInstall?: (callback: InstallCallback) => ChildProcess;
  stopProcessTree?: (child: ChildProcess) => Promise<void>;
  installTimeoutMs?: number;
}>;

/** Children stay owned by this scope until the process and its stdio close. */
export class ClaudeCodeProcessScope {
  private readonly children = new Map<ChildProcess, Promise<void>>();
  private accepting = true;
  private stopFlight?: Promise<void>;

  constructor(private readonly stopProcessTree: (child: ChildProcess) => Promise<void> = child => stopChildProcessTree(child)) {}

  assertAccepting(): void {
    if (!this.accepting) throw new Error("Claude Code control plugin is stopping.");
  }

  track(child: ChildProcess): void {
    const closed = new Promise<void>(resolve => child.once("close", () => { this.children.delete(child); resolve(); }));
    this.children.set(child, closed);
    if (!this.accepting) {
      void this.terminate(child).catch(() => undefined);
      throw new Error("Claude Code control plugin is stopping.");
    }
  }

  join(child: ChildProcess): Promise<void> {
    const closed = this.children.get(child);
    if (!closed) return Promise.resolve();
    return closed;
  }

  async terminate(child: ChildProcess): Promise<void> {
    try { await this.stopProcessTree(child); }
    catch (error) { if (child.exitCode === null && !child.kill()) throw error; }
  }

  stop(): Promise<void> {
    this.accepting = false;
    return this.stopFlight ??= (async () => {
      while (this.children.size) {
        await Promise.allSettled([...this.children.keys()].map(child => this.terminate(child)));
      }
    })();
  }
}

export class ClaudeCodeControlService {
  private readonly scope: ClaudeCodeProcessScope;

  constructor(private readonly dependencies: ClaudeCodeControlDependencies = {}) {
    this.scope = new ClaudeCodeProcessScope(dependencies.stopProcessTree);
  }

  async install(): Promise<ClaudeCodeInstallResult> {
    this.scope.assertAccepting();
    let child: ChildProcess | undefined;
    try {
      return await new Promise<ClaudeCodeInstallResult>((resolve, reject) => {
        const execute = this.dependencies.execInstall ?? (callback => {
          const npmCli = resolveNpmCli({ execPath: process.execPath, env: process.env });
          this.scope.assertAccepting();
          return execFile(
            process.execPath,
            [npmCli, "install", "-g", "@anthropic-ai/claude-code"],
            {
              shell: false,
              windowsHide: true,
              timeout: this.dependencies.installTimeoutMs ?? getTimeoutMs("agent.claudeCode.install", 900_000),
              env: { ...process.env }
            },
            callback
          );
        });
        this.scope.assertAccepting();
        child = execute((error, stdout, stderr) => {
          if (!error) { resolve({ stdout, stderr }); return; }
          reject(Object.assign(new Error(error.message), {
            stdout,
            stderr: stderr?.trim() || String((error as { stderr?: string }).stderr ?? "")
          }));
        });
        const tracked = child;
        this.scope.track(tracked);
        tracked.once("error", reject);      });
    } finally {
      if (child) await this.scope.join(child);
    }
  }

  /** A browser/device login is interactive; the user runs the returned command themselves. */
  login(): ClaudeCodeLoginGuidance {
    this.scope.assertAccepting();
    return claudeCodeLoginGuidance();
  }

  async stop(): Promise<void> {
    await this.scope.stop();
  }
}

export function describeClaudeCodeInstallFailure(error: unknown): ClaudeCodeInstallFailure {
  const detail = error as { message?: string; stderr?: string };
  const stderr = typeof detail?.stderr === "string" ? detail.stderr.trim() : "";
  const message = typeof detail?.message === "string" ? detail.message.trim() : String(error);
  return {
    error: [message, stderr].filter(Boolean).join(" | ").slice(0, 2_000) || "安装失败，未返回错误详情。",
    ...(stderr ? { stderr: stderr.slice(0, 2_000) } : {})
  };
}
