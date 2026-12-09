import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { discoverWindsurfEnvironment } from "../windsurfDiscovery.js";

/**
 * Manager-side view of the Windsurf adapter: a read-only status report and a
 * "bring my editor to the front" action. Neither call creates a session, starts a
 * Cascade turn or writes user-level Windsurf configuration.
 */

export async function getWindsurfStatus(rootDir: string): Promise<Record<string, unknown>> {
  const environment = await discoverWindsurfEnvironment({ stateRoot: rootDir });
  return {
    installed: environment.ide.detected,
    ideExecutables: [...environment.ide.executables],
    installDirs: [...environment.ide.installDirs],
    userDataDirs: [...environment.ide.userDataDirs],
    pathLauncher: environment.ide.pathLauncher,
    // Deliberately no `loggedIn`: there is no local login probe for Windsurf.
    authMessage: environment.ide.detected
      ? "Windsurf 没有公开的本地登录状态查询接口；请在 IDE 里确认账号状态。"
      : "未检测到 Windsurf，无法判断登录状态。",
    codeiumHome: environment.codeium.codeiumHome,
    windsurfHome: environment.codeium.windsurfHome,
    cascadeHistoryDir: environment.codeium.cascadeHistoryDir,
    cascadeHistoryEntries: environment.codeium.cascadeHistoryEntries,
    cascadeHistoryUpdatedAt: environment.codeium.cascadeHistoryUpdatedAt,
    transcriptsDir: environment.codeium.transcriptsDir,
    transcriptCount: environment.codeium.transcriptCount,
    hooksConfigPath: environment.codeium.hooksConfigPath,
    hooksConfigured: environment.codeium.hooksConfigured,
    mcpConfigPath: environment.codeium.mcpConfigPath,
    mcpConfigured: environment.codeium.mcpConfigured,
    memoriesDir: environment.codeium.memoriesDir,
    skillsDir: environment.codeium.skillsDir,
    plansDir: environment.codeium.plansDir,
    capabilities: environment.capabilities,
    blocker: environment.blocker,
    warnings: [...environment.warnings],
    nextStep: "在 Windsurf 里打开 Cascade 面板，粘贴剪贴板内容后自行确认发送。"
  };
}

function spawnDetached(command: string, args: string[]): void {
  const child = spawn(command, args, { detached: true, stdio: "ignore", windowsHide: true });
  child.unref();
}

/**
 * Opens the Windsurf editor with no prompt. Success means a launch attempt only:
 * editor readiness, account state and any Cascade turn stay outside this boundary.
 */
export function openWindsurfIde(request: Readonly<{ executable?: string; workspace?: string }> = {}): Record<string, unknown> {
  const executable = request.executable?.trim() ?? "";
  const workspace = request.workspace?.trim() ?? "";
  if (workspace) {
    let directory = false;
    try { directory = fs.statSync(workspace).isDirectory(); } catch { directory = false; }
    if (!directory) {
      return {
        ok: false,
        mode: "invalid-workspace",
        target: workspace,
        message: `工作目录不存在：${workspace}。改成已存在的项目目录，或留空让 IDE 使用上次打开的工作区。`
      };
    }
  }
  if (executable && fs.existsSync(executable)) {
    spawnDetached(executable, workspace ? [workspace] : []);
    return {
      ok: true,
      mode: "desktop",
      target: executable,
      message: `已尝试打开 Windsurf（${path.basename(executable)}${workspace ? `，工作区 ${path.basename(workspace)}` : ""}）。编辑器只是人工粘贴的目标，消息不会自动进入 Cascade。`
    };
  }
  if (process.platform === "win32") {
    spawnDetached("explorer.exe", ["shell:AppsFolder\\Windsurf"]);
    return {
      ok: true,
      mode: "desktop",
      target: "Windsurf",
      message: "未找到 Windsurf 主程序路径，已尝试通过 shell:AppsFolder 打开；如果系统没有该应用，请手动启动 Windsurf。"
    };
  }
  if (process.platform === "darwin") {
    spawnDetached("open", workspace ? ["-a", "Windsurf", workspace] : ["-a", "Windsurf"]);
    return {
      ok: true,
      mode: "desktop",
      target: "Windsurf",
      message: "已尝试用 open -a Windsurf 打开编辑器。编辑器只是人工粘贴的目标，消息不会自动进入 Cascade。"
    };
  }
  return {
    ok: false,
    mode: "unsupported",
    target: "",
    message: "打开 Windsurf 的动作目前只在 Windows 与 macOS 上实现；请手动打开编辑器。"
  };
}
