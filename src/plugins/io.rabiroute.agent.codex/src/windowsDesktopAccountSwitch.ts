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

const windowsDesktop = {
  discover: discoverWindowsCodexDesktopForSwitch,
  close: closeConfirmedWindowsCodexDesktop,
  stopped: confirmWindowsCodexDesktopStopped,
  start: () => startConfiguredWindowsCodexDesktop(undefined, { onlyIfStopped: true })
};

export function createDesktopAccountSwitch(writable: () => boolean, desktop = windowsDesktop) {
  let busy = false;
  // The existing repair and cold-start paths must not reopen Desktop during a login change.
  async function withDesktopChange<T>(work: () => Promise<T>): Promise<T> {
    if (busy) throw new Error("MODEL_SERVICE_CODEX_DESKTOP_BUSY");
    busy = true;
    try { return await work(); }
    finally { busy = false; }
  }

  async function switchAccount(callbacks: AccountSwitchCallbacks): Promise<void> {
    const target = writable() ? await desktop.discover().catch(() => undefined) : undefined;
    if (!target || !writable() || typeof callbacks?.beforeExit !== "function"
      || typeof callbacks.whileStopped !== "function" || typeof callbacks.rollback !== "function") {
      throw new Error("MODEL_SERVICE_CODEX_DESKTOP_UNAVAILABLE");
    }
    await callbacks.beforeExit();
    if (!writable()) throw new Error("MODEL_SERVICE_CODEX_DESKTOP_UNAVAILABLE");
    try {
      await desktop.close(target);
      if (!await desktop.stopped(target)) throw new Error("Desktop is still running.");
    } catch {
      // The close request may have succeeded even if its response was lost.
      if (await desktop.stopped(target).catch(() => false)) await desktop.start().catch(() => {});
      throw new Error("MODEL_SERVICE_CODEX_DESKTOP_EXIT_FAILED");
    }

    // Once closed, always finish recovery, even if the initiating HTTP request disconnects.
    try {
      await callbacks.whileStopped();
    } catch (error) {
      await desktop.start().catch(() => {});
      throw error;
    }
    try {
      await desktop.start();
    } catch {
      await restoreOriginalLogin(target, callbacks);
    }
  }

  async function restoreOriginalLogin(target: WindowsCodexDesktopTarget, callbacks: AccountSwitchCallbacks): Promise<never> {
    // A failed startup check can mean the app is running but its owner has not connected.
    // Never replace credentials underneath an unconfirmed or newly started process.
    if (!await desktop.stopped(target).catch(() => false)) throw new Error("MODEL_SERVICE_CODEX_DESKTOP_UNCONFIRMED");
    try {
      await callbacks.rollback();
      await desktop.start();
    } catch {
      throw new Error("MODEL_SERVICE_CODEX_DESKTOP_UNCONFIRMED");
    }
    throw new Error("MODEL_SERVICE_CODEX_DESKTOP_ROLLED_BACK");
  }

  return { withDesktopChange, restartForAccountSwitch: (callbacks: AccountSwitchCallbacks) =>
    withDesktopChange(() => switchAccount(callbacks)) };
}
