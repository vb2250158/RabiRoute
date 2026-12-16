import type { ComputerTarget } from "./computerControlPresentation";

export const browserFrameRates = [5, 10, 15, 24, 30, 60];
export const frameRates = [...browserFrameRates, 90, 120, 144, 165, 240];
export const screenWidths = [640, 960, 1280, 1440, 1920, 2560, 3840];
export type ExitShortcut = Pick<KeyboardEvent, "code" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey">;
export type RemoteSettings = {
  renderer: "auto" | "desktop" | "browser";
  fps: number;
  maxWidth: number;
  exitShortcut: ExitShortcut;
};
export const defaultExitShortcut: ExitShortcut = { code: "Enter", ctrlKey: true, altKey: true, shiftKey: false, metaKey: false };
export const defaultSettings: RemoteSettings = { renderer: "auto", fps: 0, maxWidth: 0, exitShortcut: defaultExitShortcut };
const storageKey = "rabi.remoteDesktop.settings";

function usableShortcutCode(code: unknown): code is string {
  return typeof code === "string" && /^[A-Za-z][A-Za-z0-9]+$/.test(code)
    && !/^(?:Unidentified|(?:Control|Alt|Shift|Meta)(?:Left|Right))$/.test(code);
}
export function shortcutFromEvent(event: KeyboardEvent): ExitShortcut | undefined {
  event.preventDefault();
  const { code, ctrlKey, altKey, shiftKey, metaKey } = event;
  if (!event.repeat && !event.isComposing && !event.getModifierState("AltGraph") && usableShortcutCode(code)) {
    return { code, ctrlKey, altKey, shiftKey, metaKey };
  }
}
export function shortcutLabel({ ctrlKey, altKey, shiftKey, metaKey, code }: ExitShortcut) {
  return [ctrlKey && "Ctrl", altKey && "Alt", shiftKey && "Shift", metaKey && "Meta",
    code.replace(/^(?:Key|Digit)(?=[A-Z0-9]$)/, "")].filter(Boolean).join("+");
}
export function readRemoteSettings(): RemoteSettings {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? "{}");
    const shortcut = saved.exitShortcut ?? JSON.parse(localStorage.getItem("rabi.remoteDesktop.exitShortcut") ?? "null");
    const { code, ctrlKey, altKey, shiftKey, metaKey } = shortcut ?? {};
    return {
      renderer: saved.renderer === "desktop" || saved.renderer === "browser" ? saved.renderer : "auto",
      fps: frameRates.includes(saved.fps) ? saved.fps : defaultSettings.fps,
      maxWidth: screenWidths.includes(saved.maxWidth) ? saved.maxWidth : 0,
      exitShortcut: usableShortcutCode(code) && [ctrlKey, altKey, shiftKey, metaKey].every(key => typeof key === "boolean")
        ? { code, ctrlKey, altKey, shiftKey, metaKey } : defaultExitShortcut
    };
  } catch { return { ...defaultSettings }; }
}
export function saveRemoteSettings(change: Partial<RemoteSettings>) {
  try {
    localStorage.setItem(storageKey, JSON.stringify({ ...readRemoteSettings(), ...change }));
    return true;
  } catch { return false; }
}

// Only a local rendering module can claim a launch. A remote node's capabilities
// or an installed Manager on another machine say nothing about this browser.
type Launch = Pick<ComputerTarget, "ownerDeviceId" | "instanceId"> & Omit<RemoteSettings, "renderer"> & { autoFps: boolean; autoWidth: boolean };
export interface DesktopRenderer {
  isAvailable(): boolean;
  open(request: Launch): boolean;
}
export function desktopRenderer(): DesktopRenderer | undefined {
  try {
    const module = (window as Window & { rabiRemoteDesktop?: DesktopRenderer }).rabiRemoteDesktop;
    if (typeof module?.open === "function" && module.isAvailable() === true) return module;
  } catch { /* The local integration is unavailable. */ }
}
function viewerRequest(token: string, timeoutMs: number, launch?: Launch & { name: string }) {
  return fetch("/api/lan-agent/desktop-renderer", {
    method: "POST", headers: { "Content-Type": "application/json", ...(token ? { "x-rabiroute-webgui-token": token } : {}) },
    body: JSON.stringify(launch ? { action: "open", ...launch } : { action: "probe" }),
    signal: AbortSignal.timeout(timeoutMs)
  });
}

export type ViewerStatus = "available" | "unavailable" | "unconfirmed" | "denied";

async function probeInstalledViewer(token: string, current?: () => boolean): Promise<ViewerStatus> {
  // Only the read-only probe is safe to repeat. An open may already own a session.
  for (const timeoutMs of [3000, 5000]) {
    if (current && !current()) return "unconfirmed";
    try {
      const response = await viewerRequest(token, timeoutMs);
      if (response.status === 401 || response.status === 403) return "denied";
      if ([408, 502, 503, 504].includes(response.status)) continue;
      if (!response.ok) return "unconfirmed";
      const available = (await response.json())?.data?.available;
      if (typeof available !== "boolean") return "unconfirmed";
      return available ? "available" : "unavailable";
    } catch (error) {
      if (!(error instanceof TypeError || (error instanceof DOMException && error.name === "TimeoutError"))) {
        return "unconfirmed";
      }
    }
  }
  return "unconfirmed";
}

export async function probeViewer(token: string): Promise<ViewerStatus> {
  return desktopRenderer() ? "available" : probeInstalledViewer(token);
}

export async function launchRemote(target: ComputerTarget, settings: RemoteSettings, deviceWidth: number,
                                   token?: string, current?: () => boolean) {
  const { instanceId, ownerDeviceId, name } = target;
  const { renderer, fps, maxWidth, exitShortcut } = settings;
  if (current && !current()) return "cancelled";
  if (renderer === "browser") return "browser";
  const module = desktopRenderer();
  if (!module) {
    const state = token === undefined ? "unavailable" : await probeInstalledViewer(token, current);
    if (current && !current()) return "cancelled";
    if (state !== "available") return renderer === "auto" ? "browser" : state;
  }
  const request = { instanceId, ownerDeviceId,
    fps: fps || 60, maxWidth: maxWidth || deviceWidth, autoFps: !fps, autoWidth: !maxWidth, exitShortcut };
  try {
    let accepted: unknown;
    if (module) accepted = module.open(request);
    else {
      const response = await viewerRequest(token!, 18000, { ...request, name });
      if (!response.ok) return "uncertain";
      accepted = (await response.json())?.data?.opened;
    }
    if (accepted === true) return "desktop";
    if (accepted !== false) return "uncertain";
  } catch { return "uncertain"; }
  return renderer === "auto" ? "browser" : "unavailable";
}
