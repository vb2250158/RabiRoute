import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";

// Use the tray's packaged Qt runtime, on the Manager's own Windows desktop.
const probe = `
import ctypes, json, os
from PySide6.QtGui import QGuiApplication

session = ctypes.c_ulong()
if not ctypes.windll.kernel32.ProcessIdToSessionId(os.getpid(), ctypes.byref(session)) or not session.value:
    raise SystemExit(1)
app = QGuiApplication(["rabi-desktop-pet-display", "-platform", "windows"])
screen = app.primaryScreen()
if screen is None:
    raise SystemExit(1)
print(json.dumps([screen.geometry().getRect(), screen.availableGeometry().getRect()]))
`;

type Point = { x: number; y: number };
type Bounds = { x: number; y: number; width: number; height: number };
export type DesktopPetPrimaryDisplay = { bounds: Bounds; workArea: Bounds; center: Point; bottomRight: Point };

function bounds(value: unknown): Bounds {
  if (!Array.isArray(value) || value.length !== 4 || !value.every(n => Number.isSafeInteger(n) && Math.abs(n) <= 100_000)) {
    throw new Error("Invalid desktop pet display geometry.");
  }
  const [x, y, width, height] = value as number[];
  if (width < 1 || height < 1 || Math.abs(x + width - 1) > 100_000 || Math.abs(y + height - 1) > 100_000) {
    throw new Error("Invalid desktop pet display extent.");
  }
  return { x, y, width, height };
}

export function parseDesktopPetPrimaryDisplay(value: unknown): DesktopPetPrimaryDisplay {
  if (!Array.isArray(value) || value.length !== 2) throw new Error("Invalid desktop pet primary display.");
  const screen = bounds(value[0]), workArea = bounds(value[1]);
  if (workArea.x < screen.x || workArea.y < screen.y || workArea.x + workArea.width > screen.x + screen.width
    || workArea.y + workArea.height > screen.y + screen.height) throw new Error("Work area is outside the desktop pet display.");
  return { bounds: screen, workArea,
    center: { x: screen.x + Math.floor(screen.width / 2), y: screen.y + Math.floor(screen.height / 2) },
    bottomRight: { x: workArea.x + workArea.width - 1, y: workArea.y + workArea.height - 1 } };
}

const execute = promisify(execFile);
export function createDesktopPetPrimaryDisplayReader(packageRoot: string | undefined) {
  let pending: Promise<DesktopPetPrimaryDisplay> | undefined;
  return async (): Promise<DesktopPetPrimaryDisplay> => {
    if (process.platform !== "win32" || !packageRoot || !path.isAbsolute(packageRoot)) {
      throw new Error("Desktop pet display is unavailable.");
    }
    if (pending) return pending;
    const cwd = path.join(packageRoot, "desktop-runtime", "python");
    const windows = process.env.SystemRoot || "C:\\Windows";
    const env = { SystemRoot: windows, WINDIR: windows,
      PATH: [cwd, path.join(windows, "System32"), windows].join(path.delimiter), TEMP: process.env.TEMP, TMP: process.env.TMP };
    pending = execute(path.join(cwd, "python.exe"), ["-I", "-c", probe], { cwd, env, windowsHide: true, timeout: 4_000, maxBuffer: 4_096 })
      .then(({ stdout }) => parseDesktopPetPrimaryDisplay(JSON.parse(stdout)))
      .finally(() => { pending = undefined; });
    return pending;
  };
}
