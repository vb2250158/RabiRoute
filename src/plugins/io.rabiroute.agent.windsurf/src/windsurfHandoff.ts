import fs from "node:fs";
import path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { config } from "@rabiroute/host-api/config";
import { reportAgentState } from "@rabiroute/host-api/agentAdapters/stateReporter";
import { atomicWriteFileSync } from "@rabiroute/host-api/shared/filePersistence";
import {
  classifyWindsurfFailure,
  discoverWindsurfEnvironment,
  windsurfFailureError,
  windsurfExecutableCandidates,
  windsurfInstallDirectories,
  type WindsurfFailure
} from "./windsurfDiscovery.js";

/**
 * Manual handoff owner for the Windsurf adapter.
 *
 * Windsurf publishes no programmable entry to Cascade, so the only honest delivery is:
 * write the rendered prompt to a local file, put it on the clipboard, and bring the
 * user's own editor to the foreground with the configured workspace. No turn is
 * started, no session is created and no result comes back through this path.
 */

export type WindsurfHandoffState = {
  agentAdapterType: "windsurf";
  monitorThreadName: string;
  monitorThreadSource: string;
  monitorProjectPath?: string;
  /** Always true: this adapter never owns a Cascade turn. */
  handoffOnly: true;
  /** Cascade cannot be addressed, so a handoff is never a confirmed injection. */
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
  statePath?: string;
};

export type WindsurfHandoffAction = Readonly<{
  ok: boolean;
  code: WindsurfFailure["kind"] | "handoff";
  message: string;
  promptPath?: string;
  copied?: boolean;
  opened?: boolean;
  executable?: string;
  workspace?: string;
  detail?: string;
}>;

const HANDOFF_NEXT_STEP =
  "在 Windsurf 里打开 Cascade 面板，粘贴剪贴板内容后自行确认发送；本端不会替你发起回合，也不会收回结果。";

let memoryState: WindsurfHandoffState | null = null;

function flag(env: Readonly<Record<string, string | undefined>>, name: string, fallback: boolean): boolean {
  const raw = env[name]?.trim().toLowerCase();
  if (!raw) return fallback;
  if (["0", "false", "off", "no"].includes(raw)) return false;
  if (["1", "true", "on", "yes"].includes(raw)) return true;
  return fallback;
}

export function windsurfOpenOnNotify(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return flag(env, "WINDSURF_OPEN_ON_NOTIFY", true);
}

/** Durable handoff state owned by this adapter, written beside the route data. */
export function windsurfStatePath(dataDir = config.dataDir): string {
  return path.join(dataDir, "windsurf", "handoff-state.json");
}

function writeStateFile(state: WindsurfHandoffState, dataDir = config.dataDir): string {
  const target = windsurfStatePath(dataDir);
  try {
    // The host atomic writer owns the temporary file, the bounded rename retry and the
    // data-mutation audit record; this package must not write the state directly.
    atomicWriteFileSync(target, `${JSON.stringify(state, null, 2)}\n`);
  } catch {
    // Diagnostics must not turn a completed handoff into a failure.
  }
  return target;
}

export function windsurfCopyToClipboardEnabled(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return flag(env, "WINDSURF_COPY_TO_CLIPBOARD", true);
}

export function windsurfWorkspace(env: Readonly<Record<string, string | undefined>> = process.env): string {
  return env.WINDSURF_CWD?.trim() ?? "";
}

export function windsurfConfiguredExecutable(env: Readonly<Record<string, string | undefined>> = process.env): string {
  return env.WINDSURF_EXE?.trim() ?? "";
}

function baseState(): WindsurfHandoffState {
  return {
    agentAdapterType: "windsurf",
    monitorThreadName: "Windsurf",
    monitorThreadSource: "manual-handoff",
    handoffOnly: true,
    injectionConfirmed: false,
    lastHandoffNextStep: HANDOFF_NEXT_STEP
  };
}

function readState(): WindsurfHandoffState {
  memoryState ??= baseState();
  return memoryState;
}

function writeState(state: WindsurfHandoffState): void {
  const persisted: WindsurfHandoffState = { ...state, statePath: windsurfStatePath() };
  memoryState = persisted;
  writeStateFile(persisted);
  reportAgentState("windsurf", persisted);
}

function spawnDetached(command: string, args: string[]): ChildProcess {
  const child = spawn(command, args, { detached: true, stdio: "ignore", windowsHide: true });
  child.unref();
  return child;
}

export function writeWindsurfPrompt(message: string, dataDir = config.dataDir): string {
  const now = new Date();
  const id = `${now.getTime()}-${Math.random().toString(36).slice(2)}`;
  const promptPath = path.join(dataDir, "windsurf-prompts", `${id}.txt`);
  // Same host atomic writer: it creates the directory, publishes atomically and records
  // the mutation audit for this handoff prompt file.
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
          reject(windsurfFailureError({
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
        reject(windsurfFailureError({
          kind: "clipboard-unavailable",
          message: `无法读取 prompt 文件：${error instanceof Error ? error.message : String(error)}`
        }));
        return;
      }
      const child = spawn("pbcopy", [], { stdio: ["pipe", "ignore", "ignore"] });
      child.on("error", reject);
      child.on("exit", code => {
        if (code && code !== 0) {
          reject(windsurfFailureError({ kind: "clipboard-unavailable", message: `pbcopy 失败（exit ${String(code)}）。` }));
          return;
        }
        resolve(true);
      });
      child.stdin?.end(content);
    });
  }
  return Promise.resolve(false);
}

/** Resolves the editor executable without launching it. */
export function resolveWindsurfExecutable(
  configured: string,
  environment: Readonly<Record<string, string | undefined>> = process.env,
  platform: NodeJS.Platform = process.platform
): string {
  const trimmed = configured.trim();
  if (trimmed) return trimmed;
  const candidates = windsurfExecutableCandidates(windsurfInstallDirectories(environment, platform), platform);
  return candidates.find(candidate => fs.existsSync(candidate)) ?? "";
}

/**
 * Opens the user's own editor. Windsurf never receives a prompt through this call:
 * the optional workspace argument is the editor's documented way to open a folder,
 * and the paste step stays with the user.
 */
export async function openWindsurfEditor(input: Readonly<{
  executable?: string;
  workspace?: string;
  platform?: NodeJS.Platform;
}> = {}): Promise<WindsurfHandoffAction> {
  const platform = input.platform ?? process.platform;
  const executable = resolveWindsurfExecutable(input.executable ?? "", process.env, platform);
  const workspace = input.workspace?.trim() ?? "";
  if (workspace) {
    let directory = false;
    try { directory = fs.statSync(workspace).isDirectory(); } catch { directory = false; }
    if (!directory) {
      const failure: WindsurfFailure = {
        kind: "workspace-missing",
        message: `Windsurf 工作目录不存在：${workspace}。请在路由里改成已存在的项目目录，或留空让 IDE 使用上次打开的工作区。`
      };
      return { ok: false, code: failure.kind, message: failure.message, workspace };
    }
  }
  try {
    if (executable) {
      spawnDetached(executable, workspace ? [workspace] : []);
      return {
        ok: true,
        code: "handoff",
        message: `已尝试打开 Windsurf${workspace ? `（工作区 ${path.basename(workspace)}）` : ""}。编辑器只用于人工粘贴，消息不会自动进入 Cascade。`,
        opened: true,
        executable,
        ...(workspace ? { workspace } : {})
      };
    }
    if (platform === "win32") {
      spawnDetached("explorer.exe", ["shell:AppsFolder\\Windsurf"]);
      return {
        ok: true,
        code: "handoff",
        message: "未找到 Windsurf 主程序路径，已尝试通过 shell:AppsFolder 打开 Windsurf；如果系统没有该应用，请手动启动。",
        opened: true
      };
    }
    if (platform === "darwin") {
      spawnDetached("open", workspace ? ["-a", "Windsurf", workspace] : ["-a", "Windsurf"]);
      return { ok: true, code: "handoff", message: "已尝试用 open -a Windsurf 打开编辑器。", opened: true };
    }
    return {
      ok: false,
      code: "not-installed",
      message: "未检测到 Windsurf 可执行文件，无法自动打开编辑器；请手动启动 Windsurf 后粘贴 prompt。"
    };
  } catch (error) {
    const failure = classifyWindsurfFailure({
      code: (error as { code?: string }).code,
      message: error instanceof Error ? error.message : String(error)
    });
    return { ok: false, code: failure.kind, message: failure.message, executable, ...(workspace ? { workspace } : {}) };
  }
}

/**
 * The single real message path for this adapter: a manual handoff.
 *
 * It always writes the prompt file. Clipboard and editor launch are best effort and
 * both are reported back to the caller; a missing editor makes the handoff fail with
 * an actionable error instead of pretending a message was delivered.
 */
export async function handoffToWindsurf(
  message: string,
  options: Readonly<{ workspace?: string; executable?: string }> = {}
): Promise<WindsurfHandoffAction> {
  const workspace = options.workspace?.trim() || windsurfWorkspace();
  const executableOverride = options.executable?.trim() || windsurfConfiguredExecutable();
  const promptPath = writeWindsurfPrompt(message);
  const copied = windsurfCopyToClipboardEnabled() ? await copyPromptToClipboard(promptPath) : false;
  // A configured executable that exists needs no probe; otherwise discover once so the
  // handoff can still reach the editor the user installed.
  const configuredExists = executableOverride !== "" && fs.existsSync(executableOverride);
  const environment = configuredExists ? null : await discoverWindsurfEnvironment({ routeExe: executableOverride });
  const targetExecutable = executableOverride || environment?.ide.executables[0] || environment?.ide.pathLauncher || "";
  const editorDetected = configuredExists || environment?.ide.detected === true;
  const shouldOpen = windsurfOpenOnNotify() && editorDetected;
  const opened = shouldOpen
    ? await openWindsurfEditor({ ...(targetExecutable ? { executable: targetExecutable } : {}), ...(workspace ? { workspace } : {}) })
    : undefined;
  const base: WindsurfHandoffState = {
    ...readState(),
    monitorThreadSource: targetExecutable || "manual-handoff",
    ...(workspace ? { monitorProjectPath: workspace } : {}),
    lastPromptPath: promptPath,
    lastCopiedToClipboard: copied
  };
  if (opened && !opened.ok) {
    const failure = classifyWindsurfFailure({ code: opened.code, message: opened.message });
    writeState({
      ...base,
      lastNotificationError: failure.message,
      lastNotificationErrorKind: failure.kind,
      lastNotificationErrorAt: new Date().toISOString()
    });
    throw windsurfFailureError(failure);
  }
  if (!editorDetected) {
    const failure: WindsurfFailure = {
      kind: "not-installed",
      message: "未检测到 Windsurf 编辑器：prompt 已写到本地文件，但无法打开 IDE。请先安装 Windsurf 后重新扫描。"
    };
    writeState({
      ...base,
      lastNotificationError: failure.message,
      lastNotificationErrorKind: failure.kind,
      lastNotificationErrorAt: new Date().toISOString()
    });
    throw windsurfFailureError(failure);
  }
  writeState({
    ...base,
    notificationCount: (base.notificationCount ?? 0) + 1,
    lastNotificationAt: new Date().toISOString(),
    lastNotificationError: undefined,
    lastNotificationErrorKind: undefined,
    lastNotificationErrorAt: undefined,
    lastOpenedExecutable: opened?.opened ? opened.executable : undefined,
    lastOpenedWorkspace: opened?.opened ? workspace || undefined : undefined
  });
  const parts = [
    "已准备好 Windsurf 人工接力的 prompt。",
    copied ? "内容已在剪贴板。" : "未能写入剪贴板，请打开 prompt 文件复制。",
    opened?.opened ? "已打开编辑器。" : "未自动打开编辑器。",
    "本端不会替你发起 Cascade 回合，也不会收回结果。"
  ];
  return {
    ok: true,
    code: "handoff",
    message: parts.join(""),
    promptPath,
    copied,
    opened: opened?.opened === true,
    ...(opened?.executable ? { executable: opened.executable } : {}),
    ...(workspace ? { workspace } : {})
  };
}

export const WINDSURF_HANDOFF_NEXT_STEP = HANDOFF_NEXT_STEP;
