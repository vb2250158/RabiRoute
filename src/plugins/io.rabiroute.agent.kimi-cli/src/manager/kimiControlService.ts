import { getTimeoutMs } from "@rabiroute/host-api/shared/timeoutSettings";
import { execFile, type ChildProcess, type ExecFileException } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { resolveNpmCli } from "@rabiroute/host-api/shared/npmCli";
import { stopChildProcessTree } from "@rabiroute/host-api/runtime/windowsProcessTree";
import { KIMI_CODE_PACKAGE } from "../kimiCliContract.js";

/** Packaged Node may omit npm while the local system npm installation remains on PATH. */
export function resolveKimiInstallNpmCli(options: { execPath?: string; env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform } = {}): string {
  const execPath = options.execPath ?? process.execPath;
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const isFile = (filename: string): boolean => {
    try { return fs.statSync(filename).isFile(); } catch { return false; }
  };
  try {
    return resolveNpmCli({ execPath, env, platform, isFile });
  } catch (error) {
    if (env.npm_execpath?.trim()) throw error;
  }
  const paths = platform === "win32" ? path.win32 : path.posix;
  const configuredPath = Object.entries(env).find(([key]) => key.toLowerCase() === "path")?.[1] ?? "";
  for (const entry of configuredPath.split(platform === "win32" ? /;(?=(?:[^"]*"[^"]*")*[^"]*$)/ : ":")) {
    const directory = entry.trim().replace(/^"(.*)"$/, "$1");
    if (!directory) continue;
    for (const name of platform === "win32" ? ["npm.cmd", "npm"] : ["npm"]) {
      const shim = paths.resolve(directory, name);
      if (!isFile(shim)) continue;
      let actual: string;
      try { actual = fs.realpathSync(shim); } catch { continue; }
      if (paths.basename(actual) === "npm-cli.js" && isFile(actual)) return actual;
      if (platform === "win32") {
        try { return resolveNpmCli({ execPath: paths.join(paths.dirname(actual), "node.exe"), env: {}, platform, isFile }); }
        catch { /* Continue to the next configured npm installation. */ }
      }
    }
  }
  throw new Error("npm CLI was not found beside Node or on the configured PATH. Repair the local Node/npm installation before installing Kimi Code CLI.");
}

/** Tracks every child this plugin starts so retirement waits for real process and stdio close. */
export class KimiControlProcessScope {
  private readonly children = new Map<ChildProcess, Promise<void>>();
  private readonly closures = new WeakMap<ChildProcess, Promise<void>>();
  private accepting = true;
  private stopFlight?: Promise<void>;
  constructor(private readonly stopProcessTree = stopChildProcessTree) {}
  track(child: ChildProcess): ChildProcess {
    const closed = new Promise<void>(resolve => child.once("close", () => { this.children.delete(child); resolve(); }));
    this.children.set(child, closed);
    this.closures.set(child, closed);
    if (!this.accepting) {
      void this.terminate(child).catch(() => {});
      throw new Error("Kimi Code CLI provider control plugin is stopping.");
    }
    return child;
  }
  assertAccepting(): void { if (!this.accepting) throw new Error("Kimi Code CLI provider control plugin is stopping."); }
  join(child: ChildProcess): Promise<void> {
    const closed = this.closures.get(child);
    if (!closed) throw new Error("Kimi Code CLI provider process is not owned by this scope.");
    return closed;
  }
  async terminate(child: ChildProcess): Promise<void> {
    try { await this.stopProcessTree(child); }
    catch (error) { if (child.exitCode === null && !child.kill()) throw error; }
    await this.join(child);
  }
  stop(): Promise<void> {
    this.accepting = false;
    return this.stopFlight ??= this.stopOwnedProcesses();
  }
  private async stopOwnedProcesses(): Promise<void> {
    while (this.children.size) {
      const outcomes = await Promise.allSettled([...this.children.keys()].map(child => this.terminate(child)));
      const failures = outcomes.flatMap(outcome => outcome.status === "rejected" ? [outcome.reason] : []);
      if (failures.length) throw new AggregateError(failures, "Kimi Code CLI provider process cleanup failed.");
    }
  }
}

type InstallCallback = (error: ExecFileException | null, stdout: string, stderr: string) => void;
export type KimiControlDependencies = Readonly<{
  execInstall?: (callback: InstallCallback) => ChildProcess;
  scope?: KimiControlProcessScope;
}>;

/**
 * Owns the single user-triggered install action.
 *
 * Kimi Code CLI signs in through `kimi login` (device code) or `/login`, so this
 * service never scripts a login: the card shows the documented path instead of
 * pretending to automate it. The official install script is offered as the
 * preferred route because it ships a single binary without Node.js.
 */
export class KimiControlService {
  private readonly scope: KimiControlProcessScope;
  constructor(private readonly dependencies: KimiControlDependencies = {}) {
    this.scope = dependencies.scope ?? new KimiControlProcessScope();
  }
  async install(): Promise<{ stdout?: string; stderr?: string }> {
    this.scope.assertAccepting();
    let child: ChildProcess | undefined;
    try {
      return await new Promise<{ stdout?: string; stderr?: string }>((resolve, reject) => {
        const execute = this.dependencies.execInstall ?? (callback => {
          const environment = { ...process.env };
          const executable = process.execPath;
          const npmCli = resolveKimiInstallNpmCli({ execPath: executable, env: environment });
          this.scope.assertAccepting();
          return execFile(executable, [npmCli, "install", "-g", KIMI_CODE_PACKAGE], {
            shell: false,
            windowsHide: true,
            timeout: getTimeoutMs("backend.manager.kimiControlService.install.execFile.timeout", 240_000),
            env: environment
          }, callback);
        });
        this.scope.assertAccepting();
        child = execute((error, stdout, stderr) => error ? reject(Object.assign(error, { stdout, stderr })) : resolve({ stdout, stderr }));
        this.scope.track(child);
        child.once("error", reject);
      });
    } finally {
      if (child) await this.scope.join(child);
    }
  }
  async stop(): Promise<void> { await this.scope.stop(); }
}
