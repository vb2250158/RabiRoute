import fs from "node:fs";
import path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { config } from "@rabiroute/host-api/config";
import { atomicWriteFileSync } from "@rabiroute/host-api/shared/filePersistence";
import { reportAgentState } from "@rabiroute/host-api/agentAdapters/stateReporter";
import {
  classifyZedFailure,
  discoverZedEnvironment,
  isZedCliExecutable,
  zedAppExecutableCandidates,
  zedCliExecutableCandidates,
  zedFailureError,
  zedInstallDirectories,
  type ZedFailure
} from "./zedDiscovery.js";

export { isZedCliExecutable };

/**
 * Manual handoff owner for the Zed adapter.
 *
 * Zed is the ACP *client*: it spawns agent sub-processes and owns every Agent Panel
 * thread, so no external process can hand it a prompt. The only honest delivery is:
 * write the rendered prompt to a local file, put it on the clipboard, and bring the
 * user's own editor to the foreground on the configured workspace. No turn is started,
 * no thread is created and no result comes back through this path.
 */

export type ZedHandoffState = {
  agentAdapterType: "zed";
  monitorThreadName: string;
  monitorThreadSource: string;
  monitorProjectPath?: string;
  /** Always true: this adapter never owns an Agent Panel thread. */
  handoffOnly: true;
  /** Agent Panel threads cannot be addressed, so a handoff is never a confirmed injection. */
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

export type ZedHandoffAction = Readonly<{
  ok: boolean;
  code: ZedFailure["kind"] | "handoff";
  message: string;
  promptPath?: string;
  copied?: boolean;
  opened?: boolean;
  executable?: string;
  workspace?: string;
  detail?: string;
}>;

const HANDOFF_NEXT_STEP =
  "在 Zed 里打开 Agent Panel，粘贴剪贴板内容后自行确认发送；本端不会替你发起线程，也不会收回结果。";

let memoryState: ZedHandoffState | null = null;

function flag(env: Readonly<Record<string, string | undefined>>, name: string, fallback: boolean): boolean {
  const raw = env[name]?.trim().toLowerCase();
  if (!raw) return fallback;
  if (["0", "false", "off", "no"].includes(raw)) return false;
  if (["1", "true", "on", "yes"].includes(raw)) return true;
  return fallback;
}

export function zedOpenOnNotify(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return flag(env, "ZED_OPEN_ON_NOTIFY", true);
}

/** Durable handoff state owned by this adapter, written beside the route data. */
export function zedStatePath(dataDir = config.dataDir): string {
  return path.join(dataDir, "zed", "handoff-state.json");
}

function writeStateFile(state: ZedHandoffState, dataDir = config.dataDir): string {
  const target = zedStatePath(dataDir);
  try {
    atomicWriteFileSync(target, `${JSON.stringify(state, null, 2)}\n`);
  } catch {
    // Diagnostics must not turn a completed handoff into a failure.
  }
  return target;
}

export function zedCopyToClipboardEnabled(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return flag(env, "ZED_COPY_TO_CLIPBOARD", true);
}

export function zedWorkspace(env: Readonly<Record<string, string | undefined>> = process.env): string {
  return env.ZED_CWD?.trim() ?? "";
}

export function zedConfiguredExecutable(env: Readonly<Record<string, string | undefined>> = process.env): string {
  return env.ZED_EXE?.trim() ?? "";
}

function baseState(): ZedHandoffState {
  return {
    agentAdapterType: "zed",
    monitorThreadName: "Zed",
    monitorThreadSource: "manual-handoff",
    handoffOnly: true,
    injectionConfirmed: false,
    lastHandoffNextStep: HANDOFF_NEXT_STEP
  };
}

function readState(): ZedHandoffState {
  memoryState ??= baseState();
  return memoryState;
}

function writeState(state: ZedHandoffState): void {
  const persisted: ZedHandoffState = { ...state, statePath: zedStatePath() };
  memoryState = persisted;
  writeStateFile(persisted);
  reportAgentState("zed", persisted);
}

function spawnDetached(command: string, args: string[]): ChildProcess {
  const child = spawn(command, args, { detached: true, stdio: "ignore", windowsHide: true });
  child.unref();
  return child;
}

export function writeZedPrompt(message: string, dataDir = config.dataDir): string {
  const now = new Date();
  const id = `${now.getTime()}-${Math.random().toString(36).slice(2)}`;
  const promptPath = path.join(dataDir, "zed-prompts", `${id}.txt`);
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
          reject(zedFailureError({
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
        reject(zedFailureError({
          kind: "clipboard-unavailable",
          message: `无法读取 prompt 文件：${error instanceof Error ? error.message : String(error)}`
        }));
        return;
      }
      const child = spawn("pbcopy", [], { stdio: ["pipe", "ignore", "ignore"] });
      child.on("error", reject);
      child.on("exit", code => {
        if (code && code !== 0) {
          reject(zedFailureError({ kind: "clipboard-unavailable", message: `pbcopy 失败（exit ${String(code)}）。` }));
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
 * Resolves the launch target without starting anything: the configured path wins, then a
 * discovered CLI (the documented entry for `zed <dir>`), then the GUI binary, then the
 * PATH launcher.
 */
export function resolveZedExecutable(
  configured: string,
  environment: Readonly<Record<string, string | undefined>> = process.env,
  platform: NodeJS.Platform = process.platform
): string {
  const trimmed = configured.trim();
  if (trimmed) return trimmed;
  const directories = zedInstallDirectories(environment, platform);
  const cli = zedCliExecutableCandidates(directories, platform).find(candidate => fs.existsSync(candidate));
  if (cli) return cli;
  const app = zedAppExecutableCandidates(directories, platform).find(candidate => fs.existsSync(candidate));
  return app ?? "";
}

/**
 * Opens the user's own editor. Zed never receives a prompt through this call: a CLI
 * target gets the documented `zed <workspace>` directory argument, and the GUI binary is
 * launched without arguments because its argument contract is not documented.
 */
export async function openZedEditor(input: Readonly<{
  executable?: string;
  workspace?: string;
  platform?: NodeJS.Platform;
}> = {}): Promise<ZedHandoffAction> {
  const platform = input.platform ?? process.platform;
  const executable = resolveZedExecutable(input.executable ?? "", process.env, platform);
  const workspace = input.workspace?.trim() ?? "";
  if (workspace) {
    let directory = false;
    try { directory = fs.statSync(workspace).isDirectory(); } catch { directory = false; }
    if (!directory) {
      const failure: ZedFailure = {
        kind: "workspace-missing",
        message: `Zed 工作目录不存在：${workspace}。请在路由里改成已存在的项目目录，或留空让编辑器使用上次打开的工作区。`
      };
      return { ok: false, code: failure.kind, message: failure.message, workspace };
    }
  }
  const cli = executable !== "" && isZedCliExecutable(executable);
  try {
    if (executable) {
      const args = cli && workspace ? [workspace] : [];
      spawnDetached(executable, args);
      return {
        ok: true,
        code: "handoff",
        message: cli
          ? `已尝试打开 Zed${workspace ? `（工作区 ${path.basename(workspace)}）` : ""}。编辑器只用于人工粘贴，消息不会自动进入 Agent Panel。`
          : `已尝试启动 Zed 主程序${workspace ? "，但没有找到 zed CLI，无法传入工作目录" : ""}。编辑器只用于人工粘贴，消息不会自动进入 Agent Panel。`,
        opened: true,
        executable,
        ...(workspace ? { workspace } : {})
      };
    }
    if (platform === "win32") {
      spawnDetached("explorer.exe", ["shell:AppsFolder\\Zed"]);
      return {
        ok: true,
        code: "handoff",
        message: "未找到 Zed 主程序路径，已尝试通过 shell:AppsFolder 打开 Zed；如果系统没有该应用，请手动启动。",
        opened: true
      };
    }
    if (platform === "darwin") {
      spawnDetached("open", workspace ? ["-a", "Zed", workspace] : ["-a", "Zed"]);
      return { ok: true, code: "handoff", message: "已尝试用 open -a Zed 打开编辑器。", opened: true };
    }
    return {
      ok: false,
      code: "not-installed",
      message: "未检测到 Zed 可执行文件，无法自动打开编辑器；请手动启动 Zed 后粘贴 prompt。"
    };
  } catch (error) {
    const failure = classifyZedFailure({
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
export async function handoffToZed(
  message: string,
  options: Readonly<{ workspace?: string; executable?: string }> = {}
): Promise<ZedHandoffAction> {
  const workspace = options.workspace?.trim() || zedWorkspace();
  const executableOverride = options.executable?.trim() || zedConfiguredExecutable();
  const promptPath = writeZedPrompt(message);
  const copied = zedCopyToClipboardEnabled() ? await copyPromptToClipboard(promptPath) : false;
  // A configured executable that exists needs no probe; otherwise discover once so the
  // handoff can still reach the editor the user installed.
  const configuredExists = executableOverride !== "" && fs.existsSync(executableOverride);
  const environment = configuredExists ? null : await discoverZedEnvironment({ routeExe: executableOverride });
  const targetExecutable = executableOverride
    || environment?.cli.executables[0]
    || environment?.editor.appExecutables[0]
    || environment?.cli.pathLauncher
    || "";
  const editorDetected = configuredExists || environment?.editor.detected === true;
  const shouldOpen = zedOpenOnNotify() && editorDetected;
  const opened = shouldOpen
    ? await openZedEditor({ ...(targetExecutable ? { executable: targetExecutable } : {}), ...(workspace ? { workspace } : {}) })
    : undefined;
  const base: ZedHandoffState = {
    ...readState(),
    monitorThreadSource: targetExecutable || "manual-handoff",
    ...(workspace ? { monitorProjectPath: workspace } : {}),
    lastPromptPath: promptPath,
    lastCopiedToClipboard: copied
  };
  if (opened && !opened.ok) {
    const failure = classifyZedFailure({ code: opened.code, message: opened.message });
    writeState({
      ...base,
      lastNotificationError: failure.message,
      lastNotificationErrorKind: failure.kind,
      lastNotificationErrorAt: new Date().toISOString()
    });
    throw zedFailureError(failure);
  }
  if (!editorDetected) {
    const failure: ZedFailure = {
      kind: "not-installed",
      message: "未检测到 Zed：prompt 已写到本地文件，但无法打开编辑器。请先安装 Zed 后重新扫描。"
    };
    writeState({
      ...base,
      lastNotificationError: failure.message,
      lastNotificationErrorKind: failure.kind,
      lastNotificationErrorAt: new Date().toISOString()
    });
    throw zedFailureError(failure);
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
    "已准备好 Zed 人工接力的 prompt。",
    copied ? "内容已在剪贴板。" : "未能写入剪贴板，请打开 prompt 文件复制。",
    opened?.opened ? "已打开编辑器。" : "未自动打开编辑器。",
    "本端不会替你发起 Agent Panel 线程，也不会收回结果。"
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

export const ZED_HANDOFF_NEXT_STEP = HANDOFF_NEXT_STEP;
