import {
  closeConfirmedWindowsCodexDesktop, confirmWindowsCodexDesktopStopped, discoverWindowsCodexDesktopForSwitch,
  startConfiguredWindowsCodexDesktop, type WindowsCodexDesktopTarget
} from "./windowsDesktopRepairLifecycle.js";

/** Model Services keeps the login transaction private. The adapter owns only the Desktop processes. */
export type AccountSwitchCallbacks = {
  beforeExit(): Promise<void>;
  whileStopped(): Promise<void>;
  rollback(): Promise<void>;
};

type SwitchObserver = {
  beforeClose(target: WindowsCodexDesktopTarget): void;
  afterStart(): void;
};

async function observe(callback: () => void) {
  // Observation cannot delay a confirmed shutdown or trigger a login rollback.
  try { await callback(); } catch { /* No evidence is better than a spurious switch failure. */ }
}

const unconfirmed = () => new Error("MODEL_SERVICE_CODEX_DESKTOP_UNCONFIRMED");

const windowsDesktop = {
  discover: discoverWindowsCodexDesktopForSwitch,
  close: closeConfirmedWindowsCodexDesktop,
  stopped: confirmWindowsCodexDesktopStopped,
  start: () => startConfiguredWindowsCodexDesktop(undefined, { onlyIfStopped: true })
};

export function createDesktopAccountSwitch(writable: () => boolean, desktop = windowsDesktop, observer?: SwitchObserver) {
  let busy = false;
  // The existing repair and cold-start paths must not reopen Desktop during a login change.
  async function withDesktopChange<T>(work: () => Promise<T>): Promise<T> {
    if (busy) throw new Error("MODEL_SERVICE_CODEX_DESKTOP_BUSY");
    busy = true;
    try { return await work(); }
    finally { busy = false; }
  }

  async function stoppedForRecovery(target: WindowsCodexDesktopTarget): Promise<boolean> {
    try { return await desktop.stopped(target); }
    catch { throw unconfirmed(); }
  }

  async function reopenAfterFailure(): Promise<void> {
    try { await desktop.start(); }
    catch { throw unconfirmed(); }
  }

  async function switchAccount(callbacks: AccountSwitchCallbacks): Promise<void> {
    const target = writable() ? await desktop.discover().catch(() => undefined) : undefined;
    if (!target || !writable() || typeof callbacks?.beforeExit !== "function"
      || typeof callbacks.whileStopped !== "function" || typeof callbacks.rollback !== "function") {
      throw new Error("MODEL_SERVICE_CODEX_DESKTOP_UNAVAILABLE");
    }
    await callbacks.beforeExit();
    if (!writable()) throw new Error("MODEL_SERVICE_CODEX_DESKTOP_UNAVAILABLE");
    if (observer) void observe(() => observer.beforeClose(target));
    try {
      await desktop.close(target);
      if (!await desktop.stopped(target)) throw new Error("Desktop is still running.");
    } catch {
      // The close request may have succeeded even if its response was lost.
      if (await stoppedForRecovery(target)) await reopenAfterFailure();
      throw new Error("MODEL_SERVICE_CODEX_DESKTOP_EXIT_FAILED");
    }

    // Once closed, always finish recovery, even if the initiating HTTP request disconnects.
    try {
      await callbacks.whileStopped();
    } catch (error) {
      await reopenAfterFailure();
      throw error;
    }
    try {
      await desktop.start();
    } catch {
      return restoreOriginalLogin(target, callbacks);
    }
    if (observer) void observe(() => observer.afterStart());
  }

  async function restoreOriginalLogin(target: WindowsCodexDesktopTarget, callbacks: AccountSwitchCallbacks): Promise<never> {
    // A failed startup check can mean the app is running but its owner has not connected.
    // Never replace credentials underneath an unconfirmed or newly started process.
    if (!await stoppedForRecovery(target)) throw unconfirmed();
    try { await callbacks.rollback(); }
    catch { throw unconfirmed(); }
    await reopenAfterFailure();
    throw new Error("MODEL_SERVICE_CODEX_DESKTOP_ROLLED_BACK");
  }

  return { withDesktopChange, restartForAccountSwitch: (callbacks: AccountSwitchCallbacks) =>
    withDesktopChange(() => switchAccount(callbacks)) };
}
