import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { warpExecutableCandidates, warpHandoffUri, WARP_APP_ID } from "./warpDiscovery.js";

/**
 * The single launch decision shared by the Gateway handoff and the Manager control action.
 *
 * Every branch opens a Warp surface and stops there: the documented deep link runs no
 * command, prompt or script, and a plain executable launch only focuses or starts the app.
 * Keeping one planner means the two callers can never drift into different semantics.
 */

export type WarpLaunchPlan =
  | Readonly<{
      kind: "executable";
      command: string;
      args: string[];
      executable: string;
      uri: string;
      message: string;
    }>
  | Readonly<{
      kind: "deep-link";
      command: string;
      args: string[];
      uri: string;
      message: string;
    }>
  | Readonly<{ kind: "invalid-workspace"; workspace: string; uri: string; message: string }>
  | Readonly<{ kind: "unsupported"; uri: string; message: string }>;

/** Resolves the Warp executable without launching it. */
export function resolveWarpExecutable(
  configured: string,
  platform: NodeJS.Platform = process.platform
): string {
  const trimmed = configured.trim();
  if (trimmed) return trimmed;
  return warpExecutableCandidates(platform).find(candidate => fs.existsSync(candidate)) ?? "";
}

export function planWarpLaunch(input: Readonly<{
  executable?: string;
  workspace?: string;
  platform?: NodeJS.Platform;
}> = {}): WarpLaunchPlan {
  const platform = input.platform ?? process.platform;
  const workspace = input.workspace?.trim() ?? "";
  const uri = warpHandoffUri(workspace);
  if (workspace) {
    let directory = false;
    try { directory = fs.statSync(workspace).isDirectory(); } catch { directory = false; }
    if (!directory) {
      return {
        kind: "invalid-workspace",
        workspace,
        uri,
        message: `工作目录不存在：${workspace}。请在路由里改成已存在的项目目录，或留空让 Warp 使用上次打开的工作区。`
      };
    }
  }
  const executable = resolveWarpExecutable(input.executable ?? "", platform);
  if (executable && fs.existsSync(executable)) {
    return {
      kind: "executable",
      command: executable,
      args: workspace ? [workspace] : [],
      executable,
      uri,
      message: `已尝试打开 Warp（${path.basename(executable)}${workspace ? `，工作区 ${path.basename(workspace)}` : ""}）。它只是人工粘贴的目标，消息不会自动进入 Warp Agent。`
    };
  }
  if (platform === "win32") {
    // Documented Windows usage: pass the URI to `Start-Process`. `$args[0]` keeps the
    // workspace path out of the command string entirely.
    return {
      kind: "deep-link",
      command: "powershell.exe",
      args: ["-NoProfile", "-Command", "Start-Process -FilePath $args[0]", uri],
      uri,
      message: `未找到 Warp 主程序路径，已按文档用 Start-Process 打开 ${uri}。该深链只打开窗口，不执行任何 prompt。`
    };
  }
  if (platform === "darwin") {
    return {
      kind: "deep-link",
      command: "open",
      args: workspace ? ["-a", WARP_APP_ID, workspace] : ["-a", WARP_APP_ID],
      uri,
      message: "已尝试用 open -a Warp 打开应用。它只是人工粘贴的目标，消息不会自动进入 Warp Agent。"
    };
  }
  if (platform === "linux") {
    return {
      kind: "deep-link",
      command: "xdg-open",
      args: [uri],
      uri,
      message: `已尝试用 xdg-open 打开 ${uri}。该深链只打开窗口，不执行任何 prompt。`
    };
  }
  return {
    kind: "unsupported",
    uri,
    message: "打开 Warp 的动作目前只在 Windows、macOS 与 Linux 上实现；请手动打开 Warp。"
  };
}

/**
 * Detached launch. A missing launcher (no PowerShell, no xdg-open) must not surface as an
 * unhandled `error` event in the host process, so the listener is always attached.
 */
export function spawnWarpLaunch(plan: WarpLaunchPlan): void {
  if (plan.kind === "invalid-workspace" || plan.kind === "unsupported") return;
  const child = spawn(plan.command, plan.args, { detached: true, stdio: "ignore", windowsHide: true });
  child.on("error", () => undefined);
  child.unref();
}
