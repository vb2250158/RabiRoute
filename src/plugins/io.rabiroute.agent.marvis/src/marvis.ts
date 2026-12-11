import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { config } from "@rabiroute/host-api/config";
import { reportAgentState } from "@rabiroute/host-api/agentAdapters/stateReporter";
import { launchMarvisApp, launchMarvisUrl } from "./marvisLaunch.js";

type MarvisState = {
  agentAdapterType: "marvis";
  monitorThreadId?: string;
  monitorThreadName: string;
  monitorThreadSource: string;
  bound: boolean;
  handoffOnly?: boolean;
  notificationCount?: number;
  lastNotificationAt?: string;
  lastNotificationError?: string;
  lastNotificationErrorAt?: string;
  lastPromptPath?: string;
  lastCopiedToClipboard?: boolean;
  lastOpenedAppId?: string;
  lastOpenedUrl?: string;
};

const defaultMarvisUrl = "https://marvis.qq.com/";
const defaultMarvisAppId = "Tencent.Marvis";
let memoryState: MarvisState | null = null;

function marvisUrl(): string {
  return process.env.MARVIS_URL?.trim() || defaultMarvisUrl;
}

function marvisAppId(): string {
  return process.env.MARVIS_APP_ID?.trim() || defaultMarvisAppId;
}

function shouldOpenMarvis(): boolean {
  return process.env.MARVIS_OPEN_ON_NOTIFY !== "0";
}

function shouldOpenDesktopApp(): boolean {
  return process.env.MARVIS_OPEN_DESKTOP_APP !== "0";
}

function shouldCopyToClipboard(): boolean {
  return process.env.MARVIS_COPY_TO_CLIPBOARD !== "0";
}

function baseState(): MarvisState {
  return {
    agentAdapterType: "marvis",
    monitorThreadName: "Marvis",
    monitorThreadSource: marvisUrl(),
    bound: false,
    handoffOnly: true
  };
}

function readState(): MarvisState {
  memoryState ??= baseState();
  return memoryState;
}

function writeState(state: MarvisState): void {
  memoryState = state;
  reportAgentState("marvis", state);
}

function writePrompt(message: string): string {
  const now = new Date();
  const id = `${now.getTime()}-${Math.random().toString(36).slice(2)}`;
  const promptPath = path.join(config.dataDir, "marvis-prompts", `${id}.txt`);
  fs.mkdirSync(path.dirname(promptPath), { recursive: true });
  fs.writeFileSync(promptPath, message, "utf8");
  return promptPath;
}

function copyPromptToClipboard(message: string): Promise<boolean> {
  if (process.platform !== "win32") {
    return Promise.resolve(false);
  }

  return new Promise((resolve, reject) => {
    const child = spawn("powershell.exe", [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "[Console]::InputEncoding=[System.Text.UTF8Encoding]::new($false); Set-Clipboard -Value ([Console]::In.ReadToEnd())"
    ], {
      windowsHide: true
    });
    child.stdin.on("error", reject);
    child.stdin.end(message, "utf8");

    let stderr = "";
    child.stderr.on("data", (data) => {
      stderr += data.toString();
    });
    child.on("error", reject);
    child.on("close", (code, signal) => {
      if (code !== 0) {
        reject(new Error(`Failed to copy Marvis prompt to clipboard: ${stderr.trim() || signal || `exit code ${code}`}`));
        return;
      }
      resolve(true);
    });
  });
}

export async function notifyMarvis(message: string): Promise<void> {
  const state = readState();
  const now = new Date();
  const promptPath = writePrompt(message);
  const url = marvisUrl();
  const appId = marvisAppId();

  try {
    const copied = shouldCopyToClipboard() ? await copyPromptToClipboard(message) : false;
    let openedApp = false;
    if (shouldOpenMarvis()) {
      if (shouldOpenDesktopApp() && process.platform === "win32") {
        await launchMarvisApp(appId);
        openedApp = true;
      } else {
        await launchMarvisUrl(url);
      }
    }
    writeState({
      ...state,
      monitorThreadSource: openedApp ? appId : url,
      notificationCount: (state.notificationCount ?? 0) + 1,
      lastNotificationAt: now.toISOString(),
      lastNotificationError: undefined,
      lastNotificationErrorAt: undefined,
      lastPromptPath: promptPath,
      lastCopiedToClipboard: copied,
      lastOpenedAppId: openedApp ? appId : undefined,
      lastOpenedUrl: shouldOpenMarvis() && !openedApp ? url : undefined
    });
  } catch (error) {
    writeState({
      ...state,
      monitorThreadSource: appId || url,
      lastNotificationError: error instanceof Error ? error.message : String(error),
      lastNotificationErrorAt: new Date().toISOString(),
      lastPromptPath: promptPath
    });
    throw error;
  }
}
