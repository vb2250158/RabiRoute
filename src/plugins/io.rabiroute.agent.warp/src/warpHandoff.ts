import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { config } from "@rabiroute/host-api/config";
import { atomicWriteFileSync } from "@rabiroute/host-api/shared/filePersistence";
import { reportAgentState } from "@rabiroute/host-api/agentAdapters/stateReporter";
import {
  classifyWarpFailure,
  discoverWarpEnvironment,
  warpFailureError,
  type WarpFailure
} from "./warpDiscovery.js";
import { planWarpLaunch, resolveWarpExecutable, spawnWarpLaunch } from "./warpLaunch.js";

/**
 * Manual handoff owner for the Warp adapter.
 *
 * Warp publishes no programmable entry to an agent turn, so the only honest delivery is:
 * write the rendered prompt to a local file, put it on the clipboard, and bring the
 * user's own Warp window to the front with the configured workspace. No turn is started,
 * no conversation is created and no result comes back through this path.
 */

export { resolveWarpExecutable };

export type WarpHandoffState = {
  agentAdapterType: "warp";
  monitorThreadName: string;
  monitorThreadSource: string;
  monitorProjectPath?: string;
  /** Always true: this adapter never owns an agent turn. */
  handoffOnly: true;
  /** Warp conversations cannot be addressed, so a handoff is never a confirmed injection. */
  injectionConfirmed: false;
  lastHandoffNextStep: string;
  notificationCount?: number;
  lastNotificationAt?: string;
  lastNotificationError?: string;
  lastNotificationErrorKind?: string;
  lastNotificationErrorAt?: string;
  lastPromptPath?: string;
  lastCopiedToClipboard?: boolean;
  lastOpenedExecutable?: string;
  lastOpenedWorkspace?: string;
  /** Documented deep link used for the last launch attempt, when no executable existed. */
  lastOpenedUri?: string;
  statePath?: string;
};

export type WarpHandoffAction = Readonly<{
  ok: boolean;
  code: WarpFailure["kind"] | "handoff";
  message: string;
  promptPath?: string;
  copied?: boolean;
  opened?: boolean;
  executable?: string;
  workspace?: string;
  uri?: string;
  detail?: string;
}>;

const HANDOFF_NEXT_STEP =
  "在 Warp 的新窗格里粘贴剪贴板内容（或打开 prompt 文件复制），按 Enter 自行确认发送；本端不会替你发起回合，也不会收回结果。";

let memoryState: WarpHandoffState | null = null;

function flag(env: Readonly<Record<string, string | undefined>>, name: string, fallback: boolean): boolean {
  const raw = env[name]?.trim().toLowerCase();
  if (!raw) return fallback;
  if (["0", "false", "off", "no"].includes(raw)) return false;
  if (["1", "true", "on", "yes"].includes(raw)) return true;
  return fallback;
}

export function warpOpenOnNotify(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return flag(env, "WARP_OPEN_ON_NOTIFY", true);
}

export function warpCopyToClipboardEnabled(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return flag(env, "WARP_COPY_TO_CLIPBOARD", true);
}

export function warpWorkspace(env: Readonly<Record<string, string | undefined>> = process.env): string {
  return env.WARP_CWD?.trim() ?? "";
}

export function warpConfiguredExecutable(env: Readonly<Record<string, string | undefined>> = process.env): string {
  return env.WARP_EXE?.trim() ?? "";
}

/** Durable handoff state owned by this adapter, written beside the route data. */
export function warpStatePath(dataDir = config.dataDir): string {
  return path.join(dataDir, "warp", "handoff-state.json");
}

function writeStateFile(state: WarpHandoffState, dataDir = config.dataDir): string {
  const target = warpStatePath(dataDir);
  try {
    // Local handoff state is business-visible adapter state, so it goes through the host
    // atomic write: temporary file, fsync, bounded Windows rename retry and the storage
    // mutation audit. Rolling our own temp file + rename would bypass that audit.
    atomicWriteFileSync(target, `${JSON.stringify(state, null, 2)}\n`);
  } catch {
    // Diagnostics must not turn a completed handoff into a failure.
  }
  return target;
}

function baseState(): WarpHandoffState {
  return {
    agentAdapterType: "warp",
    monitorThreadName: "Warp",
    monitorThreadSource: "manual-handoff",
    handoffOnly: true,
    injectionConfirmed: false,
    lastHandoffNextStep: HANDOFF_NEXT_STEP
  };
}

function readState(): WarpHandoffState {
  memoryState ??= baseState();
  return memoryState;
}

function writeState(state: WarpHandoffState): void {
  const persisted: WarpHandoffState = { ...state, statePath: warpStatePath() };
  memoryState = persisted;
  writeStateFile(persisted);
  reportAgentState("warp", persisted);
}

export function writeWarpPrompt(message: string, dataDir = config.dataDir): string {
  const now = new Date();
  const id = `${now.getTime()}-${Math.random().toString(36).slice(2)}`;
  const promptPath = path.join(dataDir, "warp-prompts", `${id}.txt`);
  // The rendered prompt is user-facing content written into the Route data directory, so
  // it uses the same audited host atomic write as the handoff state.
  atomicWriteFileSync(promptPath, message);
  return promptPath;
}

/** Copies the prompt file content. Returns false when the platform has no implementation. */
export function copyPromptToClipboard(promptPath: string, platform: NodeJS.Platform = process.platform): Promise<boolean> {
  if (platform === "win32") {
    return new Promise((resolve, reject) => {
      const child = spawn("powershell.exe", [
        "-NoProfile",
        "-Command",
        "Set-Clipboard -Value (Get-Content -LiteralPath $args[0] -Raw)",
        promptPath
      ], { windowsHide: true });
      let stderr = "";
      child.stderr?.on("data", (data: Buffer) => { stderr += data.toString(); });
      child.on("error", reject);
      child.on("exit", code => {
        if (code && code !== 0) {
          reject(warpFailureError({
            kind: "clipboard-unavailable",
            message: `无法把 prompt 写入剪贴板：${stderr.trim() || `exit code ${code}`}`,
            detail: stderr.trim() || undefined
          }));
          return;
        }
        resolve(true);
      });
    });
  }
  if (platform === "darwin") {
    return new Promise((resolve, reject) => {
      let content: string;
      try {
        content = fs.readFileSync(promptPath, "utf8");
      } catch (error) {
        reject(warpFailureError({
          kind: "clipboard-unavailable",
          message: `无法读取 prompt 文件：${error instanceof Error ? error.message : String(error)}`
        }));
        return;
      }
      const child = spawn("pbcopy", [], { stdio: ["pipe", "ignore", "ignore"] });
      child.on("error", reject);
      child.on("exit", code => {
        if (code && code !== 0) {
          reject(warpFailureError({ kind: "clipboard-unavailable", message: `pbcopy 失败（exit ${String(code)}）。` }));
          return;
        }
        resolve(true);
      });
      child.stdin?.end(content);
    });
  }
  return Promise.resolve(false);
}

/**
 * Opens the user's own Warp window. Warp never receives a prompt through this call: the
 * documented `warp://action/new_window?path=` deep link only opens a window on a folder,
 * and the paste step stays with the user.
 */
export async function openWarpApp(input: Readonly<{
  executable?: string;
  workspace?: string;
  platform?: NodeJS.Platform;
}> = {}): Promise<WarpHandoffAction> {
  const workspace = input.workspace?.trim() ?? "";
  const plan = planWarpLaunch(input);
  if (plan.kind === "invalid-workspace") {
    return { ok: false, code: "workspace-missing", message: plan.message, workspace: plan.workspace, uri: plan.uri };
  }
  if (plan.kind === "unsupported") {
    return { ok: false, code: "not-installed", message: plan.message, uri: plan.uri };
  }
  try {
    spawnWarpLaunch(plan);
    return {
      ok: true,
      code: "handoff",
      message: plan.message,
      opened: true,
      uri: plan.uri,
      ...(plan.kind === "executable" ? { executable: plan.executable } : {}),
      ...(workspace ? { workspace } : {})
    };
  } catch (error) {
    const failure = classifyWarpFailure({
      code: (error as { code?: string }).code,
      message: error instanceof Error ? error.message : String(error)
    });
    return { ok: false, code: failure.kind, message: failure.message, uri: plan.uri, ...(workspace ? { workspace } : {}) };
  }
}

/**
 * The single real message path for this adapter: a manual handoff.
 *
 * It always writes the prompt file. Clipboard and app launch are best effort and both are
 * reported back to the caller; a missing Warp makes the handoff fail with an actionable
 * error instead of pretending a message was delivered.
 */
export async function handoffToWarp(
  message: string,
  options: Readonly<{ workspace?: string; executable?: string }> = {}
): Promise<WarpHandoffAction> {
  const workspace = options.workspace?.trim() || warpWorkspace();
  const executableOverride = options.executable?.trim() || warpConfiguredExecutable();
  const promptPath = writeWarpPrompt(message);
  const copied = warpCopyToClipboardEnabled() ? await copyPromptToClipboard(promptPath) : false;
  // A configured executable that exists needs no probe; otherwise discover once so the
  // handoff can still reach the Warp the user installed.
  const configuredExists = executableOverride !== "" && fs.existsSync(executableOverride);
  const environment = configuredExists ? null : await discoverWarpEnvironment({ routeExe: executableOverride });
  const targetExecutable = executableOverride || environment?.app.executables[0] || "";
  const appDetected = configuredExists || environment?.app.detected === true;
  const shouldOpen = warpOpenOnNotify() && appDetected;
  const opened = shouldOpen
    ? await openWarpApp({ ...(targetExecutable ? { executable: targetExecutable } : {}), ...(workspace ? { workspace } : {}) })
    : undefined;
  const base: WarpHandoffState = {
    ...readState(),
    monitorThreadSource: targetExecutable || opened?.uri || "manual-handoff",
    ...(workspace ? { monitorProjectPath: workspace } : {}),
    lastPromptPath: promptPath,
    lastCopiedToClipboard: copied
  };
  if (opened && !opened.ok) {
    const failure = classifyWarpFailure({ code: opened.code, message: opened.message });
    writeState({
      ...base,
      lastNotificationError: failure.message,
      lastNotificationErrorKind: failure.kind,
      lastNotificationErrorAt: new Date().toISOString()
    });
    throw warpFailureError(failure);
  }
  if (!appDetected) {
    const failure: WarpFailure = {
      kind: "not-installed",
      message: "未检测到 Warp：prompt 已写到本地文件，但无法打开应用。请先安装 Warp 后重新扫描。"
    };
    writeState({
      ...base,
      lastNotificationError: failure.message,
      lastNotificationErrorKind: failure.kind,
      lastNotificationErrorAt: new Date().toISOString()
    });
    throw warpFailureError(failure);
  }
  writeState({
    ...base,
    notificationCount: (base.notificationCount ?? 0) + 1,
    lastNotificationAt: new Date().toISOString(),
    lastNotificationError: undefined,
    lastNotificationErrorKind: undefined,
    lastNotificationErrorAt: undefined,
    lastOpenedExecutable: opened?.opened ? opened.executable : undefined,
    lastOpenedWorkspace: opened?.opened ? workspace || undefined : undefined,
    lastOpenedUri: opened?.opened ? opened.uri : undefined
  });
  const parts = [
    "已准备好 Warp 人工接力的 prompt。",
    copied ? "内容已在剪贴板。" : "未能写入剪贴板，请打开 prompt 文件复制。",
    opened?.opened ? "已打开 Warp。" : "未自动打开 Warp。",
    "本端不会替你发起 Warp Agent 回合，也不会收回结果。"
  ];
  return {
    ok: true,
    code: "handoff",
    message: parts.join(""),
    promptPath,
    copied,
    opened: opened?.opened === true,
    ...(opened?.executable ? { executable: opened.executable } : {}),
    ...(opened?.uri ? { uri: opened.uri } : {}),
    ...(workspace ? { workspace } : {})
  };
}

export const WARP_HANDOFF_NEXT_STEP = HANDOFF_NEXT_STEP;
