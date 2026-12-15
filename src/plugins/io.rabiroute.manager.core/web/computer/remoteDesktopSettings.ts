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
async function viewerRequest(token: string, launch?: Launch & { name: string }) {
  const response = await fetch("/api/lan-agent/desktop-renderer", {
    method: "POST", headers: { "Content-Type": "application/json", ...(token ? { "x-rabiroute-webgui-token": token } : {}) },
    body: JSON.stringify(launch ? { action: "open", ...launch } : { action: "probe" }),
    signal: AbortSignal.timeout(launch ? 18000 : 3000)
  });
  if (!response.ok) throw new Error("Viewer unavailable");
  return (await response.json()).data;
}

export async function viewerAvailable(token: string) {
  if (desktopRenderer()) return true;
  try { return (await viewerRequest(token)).available === true; }
  catch { return false; }
}

export async function launchRemote(target: ComputerTarget, settings: RemoteSettings, deviceWidth: number, token?: string) {
  const { renderer, fps, maxWidth, exitShortcut } = settings;
  if (renderer === "browser") return "browser";
  const module = desktopRenderer();
  if (module || (token !== undefined && await viewerAvailable(token))) {
    try {
      const request = { instanceId: target.instanceId, ownerDeviceId: target.ownerDeviceId,
        fps: fps || 60, maxWidth: maxWidth || deviceWidth, autoFps: !fps, autoWidth: !maxWidth, exitShortcut };
      const accepted = module ? module.open(request) : (await viewerRequest(token!, { ...request, name: target.name })).opened;
      if (accepted === true) return "desktop";
      if (accepted !== false) return "uncertain";
    } catch { return "uncertain"; }
  }
  return renderer === "auto" ? "browser" : "unavailable";
}
