import type { CodexDesktopRepairInstallation } from "./windowsDesktopRepairInstall.js";
import type { WindowsCodexDesktopTarget } from "./windowsDesktopRepairLifecycle.js";

type Result = { state: "skipped"; reason: "disabled" | "ready" | "unavailable" }
  | { state: "prepared"; revision: string };

type Options = {
  // Supplied by the local maintenance owner, never by the delivery request.
  enabled: () => boolean;
  readOnly: () => boolean;
  ready: () => Promise<boolean>;
  discover: () => Promise<WindowsCodexDesktopTarget | undefined>;
  install: (target: WindowsCodexDesktopTarget, validateCurrent: () => Promise<void>) => Promise<CodexDesktopRepairInstallation>;
  signal: AbortSignal;
};

/** Prepare an immutable candidate only. This owner cannot close, launch or publish a Desktop revision. */
export function createWindowsDesktopRepairPreparation(options: Options) {
  let active: Promise<Result> | undefined;
  const allowed = () => options.enabled() && !options.readOnly();
  async function prepare(): Promise<Result> {
    options.signal.throwIfAborted();
    if (!allowed()) return { state: "skipped", reason: "disabled" };
    if (await options.ready()) return { state: "skipped", reason: "ready" };
    const target = await options.discover();
    if (!target) return { state: "skipped", reason: "unavailable" };
    const validateCurrent = async () => {
      options.signal.throwIfAborted();
      if (!allowed() || await options.ready()) throw new Error("Automatic Codex Desktop preparation is no longer applicable.");
      const current = await options.discover();
      options.signal.throwIfAborted();
      if (!allowed() || !current || current.processId !== target.processId || current.started !== target.started
        || current.packageId !== target.packageId || current.backendDigest !== target.backendDigest
        || current.original !== target.original || current.desktop !== target.desktop) {
        throw new Error("The verified Codex Desktop changed during preparation.");
      }
    };
    await validateCurrent();
    const candidate = await options.install(target, validateCurrent);
    return { state: "prepared", revision: candidate.revision };
  }
  return { prepare: () => active ??= Promise.resolve().then(prepare).finally(() => { active = undefined; }) };
}
